import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { blockedEnvironment, blockedSettings, geminiSubscriptionAge, readSettings, statuslineHome } from './statuslineQuotaBridge.mjs';
import type { SubscriptionQuota } from './types.ts';

const run = promisify(execFile);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function parseAntigravityUsage(raw: unknown, now = Date.now()): SubscriptionQuota | undefined {
  if (!record(raw) || raw.status !== 'SUCCESS' || raw.num_turns !== 0
    || (raw.conversation_id != null && raw.conversation_id !== '')
    || !record(raw.usage) || Object.values(raw.usage).some(value => value !== 0)
    || !record(raw.command) || raw.command.name !== 'usage' || !record(raw.command.data)
    || !Array.isArray(raw.command.data.groups)) return;

  const result: SubscriptionQuota = { updatedAt: now };
  for (const group of raw.command.data.groups) {
    if (!record(group) || !Array.isArray(group.buckets)) continue;
    for (const bucket of group.buckets) {
      if (!record(bucket) || bucket.disabled) continue;
      const key = bucket.id === 'gemini-weekly' && bucket.window === 'weekly' ? 'weekly'
        : bucket.id === 'gemini-5h' && bucket.window === '5h' ? 'fiveHour' : undefined;
      const remaining = bucket.remaining_fraction;
      const resetsAt = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
      if (!key || typeof remaining !== 'number' || !Number.isFinite(remaining) || remaining < 0 || remaining > 1
        || !Number.isSafeInteger(resetsAt) || resetsAt <= now) continue;
      const window = { remainingPct: remaining * 100, resetsAt };
      if (!result[key] || window.remainingPct < result[key].remainingPct) result[key] = window;
    }
  }
  if (result.fiveHour || result.weekly) return result;
}

async function runUsage(env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  const result = await run('agy', ['usage', '--json'], {
    cwd, env, timeout: 10_000, maxBuffer: 128 * 1024, windowsHide: true,
  });
  return result.stdout;
}

async function nativeUsage(now: number, env: NodeJS.ProcessEnv, command: typeof runUsage, home: string) {
  if (blockedEnvironment('gemini', env)) return;
  const cliHome = statuslineHome('gemini', env, home);
  if (cliHome !== join(home, '.gemini', 'antigravity-cli')) return;
  try {
    const settings = await readSettings(cliHome);
    if (!record(settings) || blockedSettings('gemini', settings)) return;
    return parseAntigravityUsage(JSON.parse(await command(env, home)), now);
  } catch { /* Older CLI versions or unavailable accounts can still use the status line. */ }
}

export function readAntigravityQuota(
  subscriptionVerified: boolean, now = Date.now(), env = process.env, command = runUsage, home = homedir(),
) {
  // The usage command does not provide a plan name. Only publish quota after plan verification.
  return subscriptionVerified ? nativeUsage(now, env, command, home) : Promise.resolve(undefined);
}

export const geminiRenewalLeadMs = 5 * 60_000;
export function geminiSubscriptionDue(verifiedAt: number | undefined, now: number) {
  return verifiedAt === undefined || now >= verifiedAt + geminiSubscriptionAge - geminiRenewalLeadMs;
}

const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

async function runPlanTerminal(options: string, receipt: string, home: string, env: NodeJS.ProcessEnv) {
  const child = spawn('script', ['-q', '-e', '-c', 'exec agy --mode plan --settings ' + shellQuote(options), '/dev/null'], {
    cwd: home, env: { ...env, TERM: 'xterm-256color', SHELL: '/bin/sh' }, stdio: ['pipe', 'ignore', 'ignore'],
  });
  let finished = false;
  const ended = new Promise<void>(resolve => {
    const done = () => { finished = true; resolve(); };
    child.once('error', done);
    child.once('close', done);
  });
  child.stdin.on('error', () => {});
  try {
    const deadline = Date.now() + 12_000;
    while (!finished && Date.now() < deadline) {
      if (await access(receipt).then(() => true, () => false)) return true;
      await Promise.race([ended, delay(250)]);
    }
    return false;
  } finally {
    if (!finished) {
      // EOF at the blank TUI prompt exits without starting a model turn.
      child.stdin.end('\x04');
      await Promise.race([ended, delay(700)]);
      if (!finished) {
        child.kill();
        await Promise.race([ended, delay(1200)]);
      }
    }
  }
}

export async function refreshAntigravitySubscription() {
  const env = process.env;
  const home = homedir();
  // A successful first-party quota lookup confirms an existing login before opening the TUI.
  if (process.platform !== 'linux' || !await nativeUsage(Date.now(), env, runUsage, home)) return false;
  const folder = await mkdtemp(join(tmpdir(), 'lovod-gemini-plan-'));
  try {
    const receipt = join(folder, 'checked');
    const options = join(folder, 'settings.json');
    const bridge = fileURLToPath(new URL('./statuslineQuotaBridge.mjs', import.meta.url));
    const runtime = process.versions.electron ? 'ELECTRON_RUN_AS_NODE=1 ' : '';
    const command = runtime + [process.execPath, bridge, '--probe-gemini', receipt].map(shellQuote).join(' ');
    await writeFile(options, JSON.stringify({ statusLine: { type: 'command', command, stack_with_default: true, enabled: true } }), { mode: 0o600 });
    return await runPlanTerminal(options, receipt, home, env);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
