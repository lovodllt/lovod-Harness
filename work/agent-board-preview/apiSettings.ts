import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { obj } from './traceFields.ts';

export type SummarizerConfig = { baseUrl: string; apiKey: string; model: string };
type Field = keyof SummarizerConfig;
type SettingsView = { enabled: boolean; baseUrl: string; model: string; hasKey: boolean; managed: Field[] };
const fields = {
  baseUrl: 'BOARD_LLM_BASE_URL',
  apiKey: 'BOARD_LLM_API_KEY',
  model: 'BOARD_LLM_MODEL',
} satisfies Record<Field, string>;
const trim = (value: unknown) => typeof value === 'string' ? value.trim() : '';

export class SettingsError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const configPath = (env: NodeJS.ProcessEnv) => env.BOARD_CONFIG_PATH
  ? pathToFileURL(resolve(env.BOARD_CONFIG_PATH))
  : new URL('./config.json', import.meta.url);

function baseUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new SettingsError('请输入有效的接口地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new SettingsError('接口地址请使用 HTTP 或 HTTPS，密钥请填写在 API Key 栏。');
  }
  return url.href.replace(/\/+$/, '').replace(/\/(?:chat\/completions|models)$/, '');
}

export function chatCompletionsUrl(value: string) {
  return new URL(baseUrl(value) + '/chat/completions');
}

async function readDocument(path: URL): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new SettingsError('无法读取本机配置文件。', 500);
  }
}

function effectiveConfig(document: Record<string, unknown>, env: NodeJS.ProcessEnv): SummarizerConfig {
  const settings = obj(document.summarizer);
  return {
    baseUrl: trim(env.BOARD_LLM_BASE_URL) || trim(settings.baseUrl),
    apiKey: trim(env.BOARD_LLM_API_KEY) || trim(settings.apiKey),
    model: trim(env.BOARD_LLM_MODEL) || trim(settings.model),
  };
}

function activeConfig(document: Record<string, unknown>, env: NodeJS.ProcessEnv): SummarizerConfig | undefined {
  const config = effectiveConfig(document, env);
  if (obj(document.summarizer).enabled === false || !config.baseUrl || !config.apiKey || !config.model) return;
  chatCompletionsUrl(config.baseUrl);
  return config;
}

export async function readSummarizerConfig(env = process.env, path = configPath(env)) {
  try { return activeConfig(await readDocument(path), env); }
  catch { console.error('未加载摘要接口配置。'); return undefined; }
}

function view(document: Record<string, unknown>, env: NodeJS.ProcessEnv): SettingsView {
  const config = effectiveConfig(document, env);
  let safeUrl = '';
  try { if (config.baseUrl) safeUrl = baseUrl(config.baseUrl); } catch {}
  return {
    enabled: Boolean(safeUrl && config.apiKey && config.model && obj(document.summarizer).enabled !== false),
    baseUrl: safeUrl,
    model: config.model,
    hasKey: Boolean(config.apiKey),
    managed: (Object.keys(fields) as Field[]).filter(field => trim(env[fields[field]])),
  };
}

function prepare(document: Record<string, unknown>, raw: unknown, env: NodeJS.ProcessEnv, operation: 'save' | 'test' | 'models' = 'save') {
  const input = obj(raw);
  if (typeof input.enabled !== 'boolean'
    || ['baseUrl', 'apiKey', 'model'].some(field => typeof input[field] !== 'string')) {
    throw new SettingsError('设置格式不正确。');
  }
  const url = trim(input.baseUrl);
  const model = trim(input.model);
  const key = trim(input.apiKey);
  if (url.length > 1024 || model.length > 256 || key.length > 4096 || /[^\x21-\x7e]/.test(key)) {
    throw new SettingsError('接口地址、模型或 API Key 格式不正确。');
  }

  const saved = obj(document.summarizer);
  const next: Record<string, unknown> = { ...saved, enabled: operation !== 'save' || input.enabled };
  if (!trim(env.BOARD_LLM_BASE_URL)) {
    if (url) next.baseUrl = baseUrl(url); else delete next.baseUrl;
  }
  if (!trim(env.BOARD_LLM_MODEL)) {
    if (model) next.model = model; else delete next.model;
  }
  if (!trim(env.BOARD_LLM_API_KEY) && key) next.apiKey = key;
  const before = effectiveConfig(document, env);
  const after = effectiveConfig({ summarizer: next }, env);
  if ((next.enabled || trim(env.BOARD_LLM_API_KEY)) && before.apiKey && after.baseUrl && (!key || trim(env.BOARD_LLM_API_KEY))) {
    const origin = (address: string) => {
      try { return chatCompletionsUrl(address).origin; } catch { return undefined; }
    };
    if ((before.baseUrl || !trim(env.BOARD_LLM_API_KEY)) && origin(before.baseUrl) !== origin(after.baseUrl)) {
      throw new SettingsError(trim(env.BOARD_LLM_API_KEY)
        ? 'API Key 由环境变量配置。更换主机时请同步更新环境变量中的接口地址。'
        : '更换接口主机后，请重新填写该接口的 API Key。');
    }
  }
  // A saved key belongs to its endpoint. When changing hosts in rules mode, remove the old local key.
  if (!next.enabled && !key && !trim(env.BOARD_LLM_API_KEY) && url && before.baseUrl) {
    try {
      if (chatCompletionsUrl(before.baseUrl).origin !== chatCompletionsUrl(after.baseUrl).origin) delete next.apiKey;
    } catch { delete next.apiKey; }
  }
  const updated = { ...document, summarizer: next };
  if (operation === 'models') {
    if (!after.baseUrl || !after.apiKey) throw new SettingsError('请填写接口地址和 API Key。');
    return { updated, runtime: after };
  }
  const runtime = activeConfig(updated, env);
  if (next.enabled && !runtime) throw new SettingsError('请填写接口地址、模型和 API Key。');
  return { updated, runtime };
}

export function createApiSettings(env = process.env, path = configPath(env), request = fetch) {
  let pending: Promise<unknown> = Promise.resolve();
  return {
    async read() { return view(await readDocument(path), env); },
    save(raw: unknown) {
      const action = pending.then(async () => {
        const { updated, runtime } = prepare(await readDocument(path), raw, env);
        const temporary = new URL('.config-' + randomUUID() + '.tmp', path);
        try {
          await writeFile(temporary, JSON.stringify(updated, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
          await rename(temporary, path);
        } catch {
          await rm(temporary, { force: true }).catch(() => {});
          throw new SettingsError('无法保存到本机配置文件。', 500);
        }
        return { view: view(updated, env), runtime };
      });
      pending = action.catch(() => {});
      return action;
    },
    async test(raw: unknown) {
      const { runtime } = prepare(await readDocument(path), raw, env, 'test');
      try {
        const response = await request(chatCompletionsUrl(runtime!.baseUrl), {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
          headers: { Authorization: `Bearer ${runtime!.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: runtime!.model, messages: [{ role: 'user', content: '连接测试，请只回复 OK。' }] }),
        });
        if (!response.ok) throw new SettingsError(`接口返回 HTTP ${response.status}。`, 502);
        const content = obj(await response.json()).choices?.[0]?.message?.content;
        if (typeof content !== 'string' || !content.trim()) throw new SettingsError('接口未返回有效的文本回复。', 502);
        return { ok: true, model: runtime!.model };
      } catch (error) {
        if (error instanceof SettingsError) throw error;
        if (error instanceof Error && /Abort|Timeout/.test(error.name)) throw new SettingsError('连接测试超时。', 502);
        throw new SettingsError('连接失败，请检查接口地址与网络。', 502);
      }
    },
    async models(raw: unknown) {
      const { runtime } = prepare(await readDocument(path), raw, env, 'models');
      try {
        const configured = baseUrl(runtime!.baseUrl);
        const candidates = new URL(configured).pathname === '/' ? [configured, configured + '/v1'] : [configured];
        const signal = AbortSignal.timeout(8000);
        for (const [index, candidate] of candidates.entries()) {
          const another = index + 1 < candidates.length;
          const response = await request(new URL(candidate + '/models'), {
            method: 'GET', redirect: 'error', signal, headers: { Authorization: `Bearer ${runtime!.apiKey}` },
          });
          if (another && (response.status === 404 || response.status === 405)) continue;
          if (!response.ok) throw new SettingsError(`读取模型失败，接口返回 HTTP ${response.status}。`, 502);
          const data = obj(await response.json().catch(() => null)).data;
          if (!Array.isArray(data)) {
            if (another) continue;
            throw new SettingsError('接口未返回标准模型列表。', 502);
          }
          const models = [...new Set<string>(data.map(item => trim(obj(item).id)).filter(id => id && id.length <= 256))].sort();
          if (!models.length) throw new SettingsError('接口返回了空模型列表。', 502);
          return candidate === configured ? { models } : { models, baseUrl: candidate };
        }
        throw new SettingsError('接口未返回标准模型列表。', 502);
      } catch (error) {
        if (error instanceof SettingsError) throw error;
        if (error instanceof Error && /Abort|Timeout/.test(error.name)) throw new SettingsError('读取模型列表超时。', 502);
        throw new SettingsError('无法读取模型列表，请检查接口地址与网络。', 502);
      }
    },
  };
}
