import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseStatuslineQuota, readGeminiSubscription, setupStatuslineQuota, writeStatuslineQuota } from './statuslineQuotaBridge.mjs';
import { readStatuslineQuotas } from './statuslineQuota.ts';

const now = Date.parse('2026-12-02T06:00:00Z');
const reset = now + 2 * 60 * 60_000;
const gemini = {
  product: 'antigravity',
  plan_tier: 'Pro',
  email: 'never-save@example.test',
  quota: {
    'gemini-weekly': { remaining_fraction: 0.75, reset_time: new Date(reset).toISOString() },
    'gemini-fast-five-hour': { remaining_fraction: 0.9 },
    'gemini-slow-5h': { remaining_fraction: 0.7 },
    'gemini-unknown-quota': { remaining_fraction: 0.01 },
    'gemini-other-weekly': { disabled: true, remaining_fraction: 0.02 },
    '3p-weekly': { remaining_fraction: 0.05 },
  },
};
const claude = {
  rate_limits: {
    five_hour: { used_percentage: 90, resets_at: reset / 1000 },
    seven_day: { used_percentage: 100 },
  },
};

test('Antigravity maps named subscription windows and keeps the lowest available percentage', () => {
  assert.deepEqual(parseStatuslineQuota('gemini', gemini, now, {}), {
    updatedAt: now, fiveHour: { remainingPct: 70 }, weekly: { remainingPct: 75, resetsAt: reset },
  });
  assert.equal(parseStatuslineQuota('gemini', { ...gemini, plan_tier: undefined }, now, {}), undefined);
  assert.equal(parseStatuslineQuota('gemini', { ...gemini, plan_tier: 'Enterprise' }, now, {}), undefined);
  assert.equal(parseStatuslineQuota('gemini', gemini, now, { GEMINI_API_KEY: 'test' }), undefined);
});

test('Claude uses remaining percentages from subscription rolling windows and omits gateways', () => {
  assert.deepEqual(parseStatuslineQuota('claude', claude, now, {}), {
    updatedAt: now, fiveHour: { remainingPct: 10, resetsAt: reset }, weekly: { remainingPct: 0 },
  });
  assert.equal(parseStatuslineQuota('claude', { rate_limits: { ...claude.rate_limits, spend_limit: {} } }, now, {}), undefined);
  assert.equal(parseStatuslineQuota('claude', claude, now, { ANTHROPIC_BASE_URL: 'https://relay.example.test' }), undefined);
  assert.equal(parseStatuslineQuota('claude', { rate_limits: { five_hour: { used_percentage: -3 } } }, now, {}), undefined);
});

test('Status line caches keep sanitized metrics and expire each quota at its own reset', async t => {
  const geminiDir = await mkdtemp(join(tmpdir(), 'board-statusline-gemini-'));
  const claudeDir = await mkdtemp(join(tmpdir(), 'board-statusline-claude-'));
  t.after(() => Promise.all([geminiDir, claudeDir].map(path => rm(path, { recursive: true, force: true }))));
  const env = { AGENT_LOOKOUT_ANTIGRAVITY_HOME: geminiDir, CLAUDE_CONFIG_DIR: claudeDir };
  await Promise.all([
    writeStatuslineQuota('gemini', gemini, now, env),
    writeStatuslineQuota('claude', claude, now, env),
  ]);
  const text = await readFile(join(geminiDir, 'lovod-lookout-quota.json'), 'utf8');
  const cached = JSON.parse(text);
  assert.deepEqual(Object.keys(cached).sort(), ['fiveHour', 'subscription', 'updatedAt', 'weekly']);
  assert.ok(!text.includes(gemini.email));
  assert.deepEqual(Object.keys(await readStatuslineQuotas(now, env)).sort(), ['claude', 'gemini']);
  await writeFile(join(claudeDir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://relay.example.test' } }));
  assert.deepEqual(Object.keys(await readStatuslineQuotas(now, env)), ['gemini']);
  assert.deepEqual(await readStatuslineQuotas(now + 21 * 60_000, env), {
    gemini: { updatedAt: now, weekly: { remainingPct: 75, resetsAt: reset } },
  });
  assert.deepEqual(await readStatuslineQuotas(reset, env), {});
  assert.ok(await readGeminiSubscription(reset, env));
  assert.equal(await readGeminiSubscription(now + 24 * 60 * 60_000, env), undefined);
  const geminiSettings = join(geminiDir, 'settings.json');
  await writeFile(geminiSettings, JSON.stringify({ modelProvider: 'gemini' }));
  assert.deepEqual(await readStatuslineQuotas(now, env), {});
  assert.equal(await readGeminiSubscription(now, env), undefined);
  await writeFile(geminiSettings, '{}');
  await writeStatuslineQuota('gemini', { ...gemini, plan_tier: undefined }, now + 1000, env);
  assert.ok(await readGeminiSubscription(now + 1000, env));
  await writeStatuslineQuota('gemini', { ...gemini, plan_tier: 'Free' }, now + 2000, env);
  assert.equal(await readGeminiSubscription(now + 2000, env), undefined);
  assert.deepEqual(await readStatuslineQuotas(now + 2000, env), {});
});

test('Gemini verification accepts a paid plan without windows and resets on account changes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'board-statusline-plan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { AGENT_LOOKOUT_ANTIGRAVITY_HOME: dir };
  const paid = { ...gemini, quota: undefined };
  await writeStatuslineQuota('gemini', paid, now, env);
  const original = await readGeminiSubscription(now, env);
  assert.ok(original);
  assert.deepEqual(await readStatuslineQuotas(now, env), {});

  const other = { ...paid, email: 'other@example.test' };
  await writeStatuslineQuota('gemini', { ...other, plan_tier: undefined }, now + 1000, env);
  assert.equal(await readGeminiSubscription(now + 1000, env), undefined);
  await writeStatuslineQuota('gemini', other, now + 2000, env);
  assert.ok(await readGeminiSubscription(now + 2000, env));
  assert.notEqual((await readGeminiSubscription(now + 2000, env))?.id, original.id);
  assert.equal(await readGeminiSubscription(now + 2000, { ...env, GEMINI_API_KEY: 'test' }), undefined);
});

test('Status line setup preserves existing commands and opts in only recognized local installs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'board-statusline-setup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settingsFile = join(dir, 'settings.json');
  const settings = JSON.stringify({ statusLine: { command: 'existing-command' }, trust: true });
  await writeFile(settingsFile, settings);
  const env = { AGENT_LOOKOUT_ANTIGRAVITY_HOME: dir };
  assert.equal(await setupStatuslineQuota('gemini', env), 'kept');
  assert.equal(await readFile(settingsFile, 'utf8'), settings);
  await writeFile(settingsFile, JSON.stringify({ trust: true }));
  assert.equal(await setupStatuslineQuota('gemini', { ...env, GEMINI_API_KEY: 'test' }), 'api');
  assert.equal(await setupStatuslineQuota('gemini', env), 'installed');
  const actual = JSON.parse(await readFile(settingsFile, 'utf8'));
  assert.equal(actual.trust, true);
  assert.deepEqual(Object.keys(actual.statusLine).sort(), ['command', 'stack_with_default', 'type']);
  assert.match(actual.statusLine.command, /statuslineQuotaBridge\.mjs.*gemini$/);
});
