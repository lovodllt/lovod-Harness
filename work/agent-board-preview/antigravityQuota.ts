import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { blockedEnvironment, blockedSettings, readSettings, statuslineHome } from './statuslineQuotaBridge.mjs';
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

export async function readAntigravityQuota(
  subscriptionVerified: boolean, now = Date.now(), env = process.env, command = runUsage, home = homedir(),
): Promise<SubscriptionQuota | undefined> {
  // The usage command does not provide a plan name. Only refresh a subscription observed by the status line.
  if (!subscriptionVerified || blockedEnvironment('gemini', env)) return;
  const cliHome = statuslineHome('gemini', env, home);
  if (cliHome !== join(home, '.gemini', 'antigravity-cli')) return;
  try {
    const settings = await readSettings(cliHome);
    if (!record(settings) || blockedSettings('gemini', settings)) return;
    return parseAntigravityUsage(JSON.parse(await command(env, home)), now);
  } catch { /* Older CLI versions or unavailable accounts can still use the status line. */ }
}
