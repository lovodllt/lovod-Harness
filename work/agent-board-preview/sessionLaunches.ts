import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { antigravityAvailable, startAntigravityMessage } from './antigravitySend.ts';
import { codexLaunchModels, codexModelOptions, preferConfiguredCodexModel, startCodexSession } from './codexControls.ts';
import { CodexRpcError, localCodexAvailable, usesLocalCodexHome } from './codexRpc.ts';
import { sessionIdOf as dshSessionId } from '../agent-lookout/src/collector/adapters/deepseek-harness/toSession.ts';
import type { SessionModel, ToolId } from './types.ts';

const run = promisify(execFile);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const safeModel = /^[\w./:-]{1,120}$/;
const safeEffort = /^[a-z][a-z0-9_-]{0,24}$/;
type Prompt = { id: string; text: string; model?: string; effort?: string };
type LaunchResult = { state: 'started' | 'rejected' | 'unconfirmed'; taskId?: string; detail?: string };
type LaunchRow = { id: string; tool: ToolId; digest: string; state: LaunchResult['state'] | 'starting'; task_id?: string; detail?: string };
type Adapter = {
  available: () => Promise<boolean>;
  models: () => Promise<SessionModel[]>;
  defaultEfforts?: (models: SessionModel[]) => string[] | Promise<string[]>;
  start: (message: Prompt) => Promise<LaunchResult>;
};

export class SessionLaunchError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

function nativeCommand(executable: string, args: string[]) {
  if (process.platform === 'win32') {
    // Only fixed flags and validated IDs are passed in arguments. The prompt is piped separately.
    return ['cmd.exe', ['/d', '/s', '/c', [executable, ...args].join(' ')]] as const;
  }
  return [executable, args] as const;
}

async function cliOutput(executable: string, args: string[], timeout = 3000) {
  const [command, flags] = nativeCommand(executable, args);
  const { stdout, stderr } = await run(command, flags, { timeout, maxBuffer: 128 * 1024, windowsHide: true });
  return { stdout, help: stdout + stderr };
}

export function antigravityModels(text: string) {
  const models = new Map<string, SessionModel>();
  for (const line of text.split(/\r?\n/)) {
    const [key, label] = line.trim().split('\t');
    if (!safeModel.test(key) || !label?.trim()) continue;
    const variant = /^(.+)-(minimal|low|medium|high|xhigh|max)$/.exec(key);
    if (!variant) {
      models.set(key, { id: key, name: label.trim() });
      continue;
    }
    const [, id, effort] = variant;
    const item = models.get(id);
    if (item?.efforts) {
      if (!item.efforts.includes(effort)) item.efforts.push(effort);
    } else models.set(id, { id, name: label.trim().replace(/\s+\((?:minimal|low|medium|high|xhigh|max)\)$/i, ''),
      efforts: [effort], defaultEffort: effort });
  }
  return [...models.values()];
}

function onceModels(read: () => Promise<SessionModel[]>) {
  let cached: { until: number; result: Promise<SessionModel[]> } | undefined;
  return () => {
    if (!cached || Date.now() > cached.until) cached = { until: Date.now() + 60_000, result: read() };
    return cached.result;
  };
}

function startCli(executable: string, args: string[], text: string, identify: (event: Record<string, unknown>) => string | undefined) {
  return new Promise<LaunchResult>(resolve => {
    const [command, flags] = nativeCommand(executable, args);
    const child = spawn(command, flags, { cwd: homedir(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout });
    let settled = false;
    const finish = (result: LaunchResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.stdout.resume();
      resolve(result);
    };
    const timer = setTimeout(() => finish({
      state: 'unconfirmed', detail: '暂未收到新会话的回执，请先查看对应工具。',
    }), 45_000);
    timer.unref();
    child.on('error', () => finish({ state: 'rejected', detail: '无法启动所选电脑上的命令行工具。' }));
    child.stdin.on('error', () => finish({ state: 'unconfirmed', detail: '未能确认首条消息是否已送达。' }));
    child.once('close', () => finish({ state: 'rejected', detail: '命令行工具退出前没有确认新会话。请检查登录状态。' }));
    lines.on('line', line => {
      if (line.length > 65536) return;
      try {
        const event: unknown = JSON.parse(line);
        if (!event || typeof event !== 'object') return;
        const id = identify(event as Record<string, unknown>);
        if (id) finish({ state: 'started', taskId: id });
      } catch { /* Ignore non-events from the CLI. */ }
    });
    child.stdin.end(text);
  });
}

function codexCliModels() {
  return new Promise<SessionModel[]>(resolve => {
    const [command, args] = nativeCommand('codex', ['app-server']);
    const child = spawn(command, args, { cwd: homedir(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout });
    const write = (message: unknown) => child.stdin.write(JSON.stringify(message) + '\n');
    const timer = setTimeout(() => finish([]), 7000);
    let settled = false;
    let configuredModel: string | undefined;
    function finish(models: SessionModel[]) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      resolve(models);
    }
    child.stdin.on('error', () => finish([]));
    child.once('error', () => finish([]));
    child.once('close', () => finish([]));
    lines.on('line', line => {
      try {
        const event = JSON.parse(line);
        if (event.id === 1 && event.result) {
          write({ method: 'initialized' });
          write({ id: 2, method: 'config/read', params: { cwd: homedir(), includeLayers: false } });
        }
        if (event.id === 2) {
          configuredModel = event.result?.config?.model;
          write({ id: 3, method: 'model/list', params: { limit: 100 } });
        }
        if (event.id === 3) finish(preferConfiguredCodexModel(
          codexModelOptions(Array.isArray(event.result?.data) ? event.result.data : []), configuredModel));
      } catch { /* Ignore non-events from the CLI. */ }
    });
    write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'lovod_lookout', version: '0.1.0' }, capabilities: { experimentalApi: true } } });
  });
}

async function codexCliAvailable() {
  if (!usesLocalCodexHome()) return false;
  const { help } = await cliOutput('codex', ['exec', '--help']);
  return ['--json', '--model', '--config', '--skip-git-repo-check'].every(flag => help.includes(flag));
}

const claudeHelp = () => cliOutput('claude', ['--help']).then(result => result.help).catch(() => '');
const claudeEfforts = (help: string) => help.includes('--effort') ? ['low', 'medium', 'high'] : [];
const antigravityDefaultEfforts = () => cliOutput('agy', ['--help']).then(({ help }) =>
  (/^\s*--effort\s+[^\n]*\(([^()\r\n]+)\)/m.exec(help)?.[1] ?? '').split('|').map(value => value.trim()).filter(value => safeEffort.test(value)),
() => []);
export const antigravityLaunchModels = onceModels(() => cliOutput('agy', ['models'], 8000)
  .then(result => antigravityModels(result.stdout)).catch(() => []));
const adapters: Record<ToolId, Adapter> = {
  codex: {
    available: async () => await localCodexAvailable() || await codexCliAvailable(),
    models: onceModels(async () => await codexLaunchModels().catch(() => codexCliModels())),
    defaultEfforts: models => models.find(model => model.isDefault)?.efforts ?? [],
    async start(message) {
      if (await localCodexAvailable()) return startCodexSession(message);
      const { model, effort, text } = message;
      // With no running App Server, the CLI owns and persists the turn.
      return startCli('codex', ['exec', '--json', '--skip-git-repo-check', ...(model ? ['--model', model] : []),
        ...(effort ? ['--config', 'model_reasoning_effort=' + effort] : []), '-'], text, event =>
        event.type === 'thread.started' && typeof event.thread_id === 'string' && uuid.test(event.thread_id)
          ? 'codex:' + event.thread_id : undefined);
    },
  },
  gemini: {
    available: antigravityAvailable, models: antigravityLaunchModels, defaultEfforts: antigravityDefaultEfforts,
    async start({ text, model, effort }) {
      const result = await startAntigravityMessage(undefined, homedir(), text, 'agy', model && effort ? model + '-' + effort : model,
        model ? undefined : effort).started;
      if (result.conversationId && (result.state === 'processing' || result.state === 'completed')) {
        return { state: 'started', taskId: 'antigravity-cli:' + result.conversationId };
      }
      return { state: result.state === 'rejected' ? 'rejected' : 'unconfirmed', detail: result.detail };
    },
  },
  claude: {
    available: async () => {
      if (process.env.AGENT_LOOKOUT_CLAUDE_HOME?.trim() && process.env.AGENT_LOOKOUT_CLAUDE_HOME !== process.env.CLAUDE_CONFIG_DIR) return false;
      const help = await claudeHelp();
      return ['--print', '--session-id', 'stream-json'].every(flag => help.includes(flag));
    },
    models: onceModels(async () => {
      const help = await claudeHelp();
      if (!help.includes('--model')) return [];
      const efforts = claudeEfforts(help);
      return [{ id: 'sonnet', name: 'Sonnet', efforts }, { id: 'opus', name: 'Opus', efforts }, { id: 'haiku', name: 'Haiku' }];
    }),
    defaultEfforts: async () => claudeEfforts(await claudeHelp()),
    start({ id, text, model, effort }) {
      return startCli('claude', ['--print', '--verbose', '--output-format', 'stream-json', '--session-id', id,
        ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])], text,
      event => event.type === 'system' && event.subtype === 'init' && event.session_id === id ? 'claude-code:' + id : undefined);
    },
  },
  dsh: {
    available: () => cliOutput('dsh', ['headless', '--help']).then(({ help }) => help.includes('--json') && help.includes('--session-id')).catch(() => false),
    models: async () => [],
    start({ text }) {
      return startCli('dsh', ['headless', '--json', '-'], text, event =>
        event.type === 'session' && typeof event.sessionId === 'string' && /^session-[a-f0-9-]{36}$/i.test(event.sessionId)
          ? dshSessionId(event.sessionId) : undefined);
    },
  },
};

const defaultStore = () => join(dirname(process.env.BOARD_INTERVENTION_DB
  || fileURLToPath(new URL('../../logs/session-messages.sqlite', import.meta.url))), 'session-launches.sqlite');

export function createSessionLaunches(path = defaultStore(), providers = adapters) {
  let store: DatabaseSync | undefined;
  let availability: { until: number; result: Promise<ToolId[]> } | undefined;
  const inFlight = new Set<string>();
  function database() {
    if (store) return store;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    closeSync(openSync(path, 'a', 0o600));
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS launches (
        id TEXT PRIMARY KEY, tool TEXT NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, task_id TEXT, detail TEXT
      )`);
    return store = db;
  }

  function available() {
    if (availability && Date.now() < availability.until) return availability.result;
    const keys = Object.keys(providers) as ToolId[];
    const result = Promise.all(keys.map(tool => providers[tool].available().catch(() => false)))
      .then(active => keys.filter((_, i) => active[i]));
    availability = { until: Date.now() + 30_000, result };
    return result;
  }

  function view(row: LaunchRow) {
    return { id: row.id, state: row.state === 'starting' && !inFlight.has(row.id) ? 'unconfirmed' : row.state,
      taskId: row.task_id ?? undefined, detail: row.detail ?? undefined };
  }

  function find(id: string) {
    return database().prepare('SELECT * FROM launches WHERE id = ?').get(id) as LaunchRow | undefined;
  }

  return {
    available,
    async options(tool: ToolId) {
      if (!(await available()).includes(tool)) throw new SessionLaunchError('这台电脑暂不支持从看板启动此工具。', 503);
      const adapter = providers[tool];
      const models = await adapter.models();
      return { cwd: homedir(), models, defaultEfforts: await adapter.defaultEfforts?.(models) ?? [] };
    },
    receipt(tool: ToolId, id: string) {
      if (!uuid.test(id)) throw new SessionLaunchError('新建请求格式不正确。', 400);
      const row = find(id.toLowerCase());
      if (!row || row.tool !== tool) throw new SessionLaunchError('找不到新建会话的回执。', 404);
      return view(row);
    },
    submit(tool: ToolId, raw: unknown) {
      const body = raw as { requestId?: unknown; text?: unknown; model?: unknown; effort?: unknown } | null;
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (typeof body?.requestId !== 'string' || !uuid.test(body.requestId) || !text || text.length > 8000 || text.includes('\0')) {
        throw new SessionLaunchError('请输入不超过 8000 个字符的首条消息。', 400);
      }
      if ((body.model !== undefined && (typeof body.model !== 'string' || !safeModel.test(body.model)))
        || (body.effort !== undefined && (typeof body.effort !== 'string' || !safeEffort.test(body.effort)))) {
        throw new SessionLaunchError('模型或思考强度格式不正确。', 400);
      }
      const prompt: Prompt = { id: body.requestId.toLowerCase(), text, model: body.model as string | undefined, effort: body.effort as string | undefined };
      const digest = createHash('sha256').update(JSON.stringify([text, prompt.model, prompt.effort])).digest('hex');
      const db = database();
      const claim = db.prepare("INSERT OR IGNORE INTO launches (id, tool, digest, state) VALUES (?, ?, ?, 'starting')")
        .run(prompt.id, tool, digest);
      if (claim.changes) {
        inFlight.add(prompt.id);
        const finish = (result: LaunchResult) => db.prepare('UPDATE launches SET state=?, task_id=?, detail=? WHERE id=?')
          .run(result.state, result.taskId ?? null, result.detail ?? null, prompt.id);
        void (async () => {
          const adapter = providers[tool];
          if (!(await available()).includes(tool)) throw new SessionLaunchError('这台电脑暂不支持从看板启动此工具。');
          if (prompt.model) {
            const selected = (await adapter.models()).find(item => item.id === prompt.model);
            if (!selected || (prompt.effort && !selected.efforts?.includes(prompt.effort))) {
              throw new SessionLaunchError('所选模型或思考强度已不可用。');
            }
            prompt.effort ??= selected.defaultEffort;
          } else if (prompt.effort) {
            const efforts = await adapter.defaultEfforts?.(await adapter.models());
            if (!efforts?.includes(prompt.effort)) throw new SessionLaunchError('默认模型不支持所选思考强度。');
          }
          return adapter.start(prompt);
        })().then(finish, error => finish(error instanceof SessionLaunchError || error instanceof CodexRpcError
          ? { state: 'rejected', detail: error instanceof SessionLaunchError ? error.message : 'Codex 没有接受新建会话。' }
          : { state: 'unconfirmed', detail: '暂未收到新会话的回执，请先查看对应工具。' }))
          .finally(() => inFlight.delete(prompt.id)).catch(() => {});
      }
      const row = find(prompt.id);
      if (!row || row.tool !== tool || row.digest !== digest) throw new SessionLaunchError('此请求已用于另一条消息。');
      return view(row);
    },
    close() { store?.close(); },
  };
}
