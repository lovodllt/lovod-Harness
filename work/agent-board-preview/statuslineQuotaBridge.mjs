import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cacheName = 'lovod-lookout-quota.json';
const maxAgeWithoutReset = 20 * 60_000;
export const geminiSubscriptionAge = 24 * 60 * 60_000;
const settingsLimit = 1024 * 1024;
const providers = ['gemini', 'claude'];
const antigravityPlans = new Set([
  'pro', 'pro paid', 'pro trial', 'paid pro', 'ultra', 'plus',
  'ai pro', 'ai ultra', 'ai plus', 'google ai pro', 'google ai ultra', 'google ai plus',
]);

const record = value => value != null && typeof value === 'object' && !Array.isArray(value);
const percentage = (value, max = 100) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;
const geminiPlan = payload => typeof payload?.plan_tier === 'string' ? payload.plan_tier.toLowerCase().trim() : '';

function verifiedSubscription(data, now) {
  const proof = data?.subscription;
  if (record(proof) && Number.isSafeInteger(proof.verifiedAt) && proof.verifiedAt > 0
    && proof.verifiedAt <= now + 30_000 && now - proof.verifiedAt < geminiSubscriptionAge
    && typeof proof.id === 'string' && typeof proof.salt === 'string') return proof;
}

function accountFingerprint(payload, salt) {
  const address = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (address) return createHash('sha256').update(salt + '\0' + address).digest('hex');
}

export function statuslineHome(provider, env = process.env, home = homedir()) {
  return provider === 'gemini'
    ? resolve(env.AGENT_LOOKOUT_ANTIGRAVITY_HOME?.trim() || join(home, '.gemini', 'antigravity-cli'))
    : resolve(env.AGENT_LOOKOUT_CLAUDE_HOME?.trim() || env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude'));
}

export function blockedEnvironment(provider, env) {
  const flags = provider === 'gemini'
    ? ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GEMINI_BASE_URL', 'GOOGLE_VERTEX_BASE_URL', 'AGY_ADC_AUTH']
    : ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
      'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
  return flags.some(key => {
    const value = env?.[key];
    return typeof value === 'string' && value.trim() !== '' && !/^(?:0|false|no)$/i.test(value.trim());
  });
}

export function blockedSettings(provider, settings) {
  return (provider === 'gemini' && settings.modelProvider === 'gemini') || blockedEnvironment(provider, settings.env);
}

function geminiWindow(bucketId) {
  const name = bucketId.toLowerCase().split(/[^a-z0-9]+/).join('-');
  // Antigravity reports partner-model subscriptions in separate 3p buckets.
  if (!name.startsWith('gemini-')) return;
  if (/(?:^|-)(?:weekly|week|7d|seven-day|7-day)(?:-|$)/.test(name)) return 'weekly';
  if (/(?:^|-)(?:5h|5hr|5hour|fivehour|five-hour|5-hour)(?:-|$)/.test(name)) return 'fiveHour';
}

export function parseStatuslineQuota(provider, payload, now = Date.now(), env = process.env) {
  if (!record(payload) || blockedEnvironment(provider, env)) return;
  const quota = { updatedAt: now };
  if (provider === 'gemini') {
    if (payload.product !== 'antigravity' || !antigravityPlans.has(geminiPlan(payload)) || !record(payload.quota)) return;
    for (const [bucketId, bucket] of Object.entries(payload.quota)) {
      const kind = geminiWindow(bucketId);
      if (!kind || !record(bucket) || bucket.disabled || !percentage(bucket.remaining_fraction, 1)) continue;
      const resetsAt = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : undefined;
      if (Number.isFinite(resetsAt) && resetsAt <= now) continue;
      const value = { remainingPct: bucket.remaining_fraction * 100 };
      if (Number.isFinite(resetsAt)) value.resetsAt = resetsAt;
      if (!quota[kind] || value.remainingPct < quota[kind].remainingPct) quota[kind] = value;
    }
  } else if (provider === 'claude') {
    const limits = payload.rate_limits;
    // Claude Code emits these rolling fields for subscriptions. Gateway spend uses its own field.
    if (!record(limits) || Object.hasOwn(limits, 'spend_limit')) return;
    for (const [field, kind] of [['five_hour', 'fiveHour'], ['seven_day', 'weekly']]) {
      const window = limits[field];
      if (!record(window) || !percentage(window.used_percentage)) continue;
      const resetsAt = typeof window.resets_at === 'number' ? window.resets_at * 1000 : undefined;
      if (Number.isFinite(resetsAt) && resetsAt <= now) continue;
      const value = { remainingPct: 100 - window.used_percentage };
      if (Number.isFinite(resetsAt)) value.resetsAt = resetsAt;
      quota[kind] = value;
    }
  }
  return quota.fiveHour || quota.weekly ? quota : undefined;
}

async function readJson(path, limit) {
  if ((await stat(path)).size > limit) throw new Error('File exceeds quota data size limit');
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
}

export async function readSettings(home) {
  return readJson(join(home, 'settings.json'), settingsLimit).catch(error => {
    if (error.code === 'ENOENT') return {};
    throw error;
  });
}

async function atomicWrite(path, text) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, text, { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

async function readQuotaData(provider, now, env) {
  if (blockedEnvironment(provider, env)) return;
  const home = statuslineHome(provider, env);
  try {
    const data = await readJson(join(home, cacheName), 1024);
    if (!record(data) || !Number.isSafeInteger(data.updatedAt) || data.updatedAt <= 0 || data.updatedAt > now + 30_000) return;
    const settings = await readSettings(home);
    if (!record(settings) || blockedSettings(provider, settings)) return;
    return data;
  } catch { /* A missing or unreadable local status line sample leaves the icon plain. */ }
}

export async function readGeminiSubscription(now = Date.now(), env = process.env) {
  const proof = verifiedSubscription(await readQuotaData('gemini', now, env), now);
  return proof ? { id: proof.id, verifiedAt: proof.verifiedAt } : undefined;
}

export async function readStatuslineQuotaFile(provider, now = Date.now(), env = process.env) {
  const data = await readQuotaData(provider, now, env);
  if (!data || (provider === 'gemini' && data.subscription && !verifiedSubscription(data, now))) return;
  const quota = { updatedAt: data.updatedAt };
  for (const kind of ['fiveHour', 'weekly']) {
    const window = data[kind];
    if (!record(window) || !percentage(window.remainingPct)) continue;
    if (window.resetsAt == null ? now - data.updatedAt > maxAgeWithoutReset
      : !Number.isSafeInteger(window.resetsAt) || window.resetsAt <= now) continue;
    quota[kind] = { remainingPct: window.remainingPct, ...(window.resetsAt != null ? { resetsAt: window.resetsAt } : {}) };
  }
  if (quota.fiveHour || quota.weekly) return quota;
}

export async function writeStatuslineQuota(provider, payload, now = Date.now(), env = process.env) {
  const home = statuslineHome(provider, env);
  const path = join(home, cacheName);
  const settings = await readSettings(home);
  const allowed = record(settings) && !blockedSettings(provider, settings) && !blockedEnvironment(provider, env);
  const quota = allowed ? parseStatuslineQuota(provider, payload, now, env) : undefined;
  const old = await readJson(path, 1024).catch(() => undefined);
  if (provider === 'gemini' && allowed && payload?.product === 'antigravity') {
    const plan = geminiPlan(payload);
    const previous = verifiedSubscription(old, now);
    const salt = previous?.salt ?? randomUUID();
    const account = accountFingerprint(payload, salt);
    const sameAccount = previous && (account ? account === previous.account : !previous.account);
    // Authentication and quotas can arrive on separate status-line updates.
    if (!plan && ((account && sameAccount) || (!account && ['initializing', 'authenticating'].includes(payload.agent_state)))) return;
    if (antigravityPlans.has(plan)) {
      if (sameAccount && now >= old.updatedAt && now - previous.verifiedAt < 60_000
        && (!quota || (JSON.stringify(old.fiveHour) === JSON.stringify(quota.fiveHour)
          && JSON.stringify(old.weekly) === JSON.stringify(quota.weekly)))) return;
      const subscription = { id: sameAccount ? previous.id : randomUUID(), salt, account, verifiedAt: now };
      const windows = quota ?? (sameAccount ? { updatedAt: old.updatedAt, fiveHour: old.fiveHour, weekly: old.weekly } : { updatedAt: now });
      await atomicWrite(path, JSON.stringify({ ...windows, subscription }));
      return;
    }
  }
  if (!quota) {
    await rm(path, { force: true });
    return;
  }
  if (record(old) && now >= old.updatedAt && now - old.updatedAt < 60_000
    && JSON.stringify(old.fiveHour) === JSON.stringify(quota.fiveHour)
    && JSON.stringify(old.weekly) === JSON.stringify(quota.weekly)) return;
  await atomicWrite(path, JSON.stringify(quota));
}

function bridgeCommand(provider, path, platform) {
  if (platform === 'win32') {
    if (/["%!`$\r\n]/.test(path)) throw new Error('The status-line script path contains unsupported Windows shell characters.');
    const executable = process.execPath.replaceAll('\\', '/');
    // An unquoted absolute path works across cmd, Git Bash and PowerShell. With spaces,
    // Claude's two shells need different invocation syntax, so use its documented node command.
    const launcher = /^[a-zA-Z0-9_:/.-]+$/.test(executable) ? executable : 'node';
    return launcher + ' "' + path.replaceAll('\\', '/') + '" ' + provider;
  }
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  return quote(process.execPath) + ' ' + quote(path) + ' ' + provider;
}

export async function setupStatuslineQuota(provider, env = process.env, platform = process.platform) {
  if (!providers.includes(provider)) throw new Error('Choose gemini or claude.');
  const home = statuslineHome(provider, env);
  if (!(await stat(home).catch(() => undefined))?.isDirectory()) return 'not-installed';
  const settings = await readSettings(home);
  if (!record(settings)) throw new Error('The existing settings are not a JSON object.');
  if (Object.hasOwn(settings, 'statusLine')) return 'kept';
  if (blockedEnvironment(provider, env) || blockedSettings(provider, settings)) return 'api';
  settings.statusLine = {
    type: 'command',
    command: bridgeCommand(provider, fileURLToPath(import.meta.url), platform),
    ...(provider === 'gemini' ? { stack_with_default: true } : {}),
  };
  await atomicWrite(join(home, 'settings.json'), JSON.stringify(settings, null, 2) + '\n');
  return 'installed';
}

async function main([operation, selection]) {
  const probe = operation === '--probe-gemini';
  const provider = probe ? 'gemini' : operation === '--setup' ? selection : operation;
  if (!providers.includes(provider)) {
    throw new Error('Usage: node statuslineQuotaBridge.mjs --setup gemini|claude');
  }
  if (operation === '--setup') {
    const result = await setupStatuslineQuota(provider);
    console.log({
      installed: '已配置额度采集，重开 CLI 后生效。',
      kept: '已保留现有状态栏配置。',
      'not-installed': '没有检测到 CLI 配置目录。',
      api: '检测到 API 或中转配置，暂未启用额度采集。',
    }[result]);
    return;
  }
  // Status line stdin also contains other session metadata. Save only normalized quota fields.
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > settingsLimit) return;
    chunks.push(chunk);
  }
  try {
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (probe && (payload?.product !== 'antigravity' || !geminiPlan(payload))) return;
    await writeStatuslineQuota(provider, payload);
    if (probe && selection) await atomicWrite(selection, 'checked');
  }
  catch { /* Keep the CLI status line usable when the snapshot cannot be written. */ }
}

const source = fileURLToPath(import.meta.url);
if (process.argv[1] && basename(source) === 'statuslineQuotaBridge.mjs' && resolve(process.argv[1]) === source) {
  await main(process.argv.slice(2)).catch(() => {
    console.error('未能配置额度采集，原配置文件已保留。');
    process.exitCode = 1;
  });
}
