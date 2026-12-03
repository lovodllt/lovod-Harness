import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { geminiRenewalLeadMs, geminiSubscriptionDue, parseAntigravityUsage, readAntigravityQuota } from './antigravityQuota.ts';
import { geminiSubscriptionAge } from './statuslineQuotaBridge.mjs';

const now = Date.parse('2026-12-02T06:00:00Z');
const reset = now + 3600_000;
const reset_time = new Date(reset).toISOString();
const weekly = { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.375, reset_time };
const fiveHour = { id: 'gemini-5h', window: '5h', remaining_fraction: 0, reset_time };
const usageResponse = {
  status: 'SUCCESS', conversation_id: '', num_turns: 0, usage: { total_tokens: 0 },
  command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [weekly, fiveHour] },
    { name: 'Other models', buckets: [{ ...weekly, id: '3p-weekly', remaining_fraction: 1 }] },
  ] } },
};

test('Antigravity usage reads Gemini windows including zero remaining quota', () => {
  const quota = parseAntigravityUsage(usageResponse, now);
  assert.deepEqual(quota, { updatedAt: now, weekly: { remainingPct: 37.5, resetsAt: reset }, fiveHour: { remainingPct: 0, resetsAt: reset } });
  assert.equal(parseAntigravityUsage(usageResponse, reset), undefined);
});

test('Antigravity usage rejects responses that are not zero-turn quota queries', () => {
  for (const fields of [
    { status: 'FAILED' }, { num_turns: 1 }, { usage: { total_tokens: 1 } },
    { command: { ...usageResponse.command, name: 'other' } }, { conversation_id: 'conversation' },
  ]) assert.equal(parseAntigravityUsage({ ...usageResponse, ...fields }, now), undefined);
});

test('Antigravity renews plan verification shortly before it expires', () => {
  const renewal = now + geminiSubscriptionAge - geminiRenewalLeadMs;
  assert.equal(geminiSubscriptionDue(undefined, now), true);
  assert.equal(geminiSubscriptionDue(now, renewal - 1), false);
  assert.equal(geminiSubscriptionDue(now, renewal), true);
  assert.equal(geminiSubscriptionDue(now, now + geminiSubscriptionAge), true);
});

test('Antigravity usage needs a verified local subscription and excludes API or relay settings', async t => {
  const home = await mkdtemp(join(tmpdir(), 'board-agy-quota-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, '.gemini', 'antigravity-cli');
  await mkdir(dir, { recursive: true });
  let calls = 0;
  const command = async () => { calls++; return JSON.stringify(usageResponse); };
  assert.equal(await readAntigravityQuota(false, now, {}, command, home), undefined);
  assert.equal(await readAntigravityQuota(true, now, { GOOGLE_API_KEY: 'test' }, command, home), undefined);
  assert.equal(await readAntigravityQuota(true, now, { AGENT_LOOKOUT_ANTIGRAVITY_HOME: home }, command, home), undefined);
  const file = join(dir, 'settings.json');
  await writeFile(file, JSON.stringify({ env: { GOOGLE_GEMINI_BASE_URL: 'https://relay.example.test' } }));
  assert.equal(await readAntigravityQuota(true, now, {}, command, home), undefined);
  await writeFile(file, JSON.stringify({ modelProvider: 'gemini' }));
  assert.equal(await readAntigravityQuota(true, now, {}, command, home), undefined);
  assert.equal(calls, 0);
  await writeFile(file, '{}');
  assert.ok(await readAntigravityQuota(true, now, {}, command, home));
  assert.equal(calls, 1);
});
