import assert from 'node:assert/strict';
import test from 'node:test';
import { readCodexQuota } from './codexQuota.ts';

const chatgpt = { account: { type: 'chatgpt', planType: 'plus' } };
const standardConfig = { config: { model_provider: 'openai' } };

function fakeCodex(account: unknown, config: unknown, limits: unknown) {
  const calls: { method: string; params: unknown }[] = [];
  const values: Record<string, unknown> = {
    'account/read': account, 'config/read': config, 'account/rateLimits/read': limits,
  };
  let closed = false;
  return {
    calls,
    async connect() {
      return {
        async request<T>(method: string, params: unknown) {
          calls.push({ method, params });
          if (values[method] instanceof Error) throw values[method];
          return values[method] as T;
        },
        close() { closed = true; },
      };
    },
    closed: () => closed,
  };
}

test('Codex quota uses the subscription bucket and classifies windows by duration', async () => {
  const reset = Math.ceil(Date.now() / 1000) + 3600;
  const fake = fakeCodex(chatgpt, standardConfig, {
    rateLimits: { limitId: 'codex_other', primary: { usedPercent: 5, windowDurationMins: 300 } },
    rateLimitsByLimitId: {
      codex: {
        primary: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: reset },
        secondary: { usedPercent: 43, windowDurationMins: 300, resetsAt: null },
      },
    },
  });
  const quota = await readCodexQuota(fake.connect);
  assert.deepEqual(quota?.weekly, { remainingPct: 0, resetsAt: reset * 1000 });
  assert.deepEqual(quota?.fiveHour, { remainingPct: 57 });
  assert.equal(typeof quota?.updatedAt, 'number');
  assert.deepEqual(fake.calls, [
    { method: 'account/read', params: { refreshToken: false } },
    { method: 'config/read', params: { includeLayers: false } },
    { method: 'account/rateLimits/read', params: null },
  ]);
  assert.ok(fake.closed());
});

test('Codex quota hides API and unrecognized subscription accounts', async () => {
  for (const account of [null, { type: 'apiKey' }, { type: 'chatgpt' }, { type: 'chatgpt', planType: 'unknown' },
    { type: 'chatgpt', planType: 'unrecognized' }]) {
    const fake = fakeCodex({ account }, standardConfig, undefined);
    assert.equal(await readCodexQuota(fake.connect), undefined);
    assert.deepEqual(fake.calls.map(call => call.method), ['account/read']);
    assert.ok(fake.closed());
  }
});

test('Codex quota uses ChatGPT defaults for a named first-party provider without a base URL', async () => {
  const fake = fakeCodex({ ...chatgpt, workspaceRouting: { backendOrigin: 'https://chatgpt.com' } }, {
    config: {
      model_provider: 'custom', chatgpt_base_url: 'https://chatgpt.com/backend-api/',
      model_providers: { custom: { name: 'OpenAI', requires_openai_auth: true, wire_api: 'responses', supports_websockets: false } },
    },
  }, { rateLimits: { limitId: 'codex', primary: { usedPercent: 20, windowDurationMins: 10_080 } } });
  assert.deepEqual((await readCodexQuota(fake.connect))?.weekly, { remainingPct: 80 });
});

test('Codex quota hides non-official endpoints and provider-owned credentials', async () => {
  const named = (overrides: Record<string, unknown>) => ({
    model_provider: 'custom', model_providers: { custom: { requires_openai_auth: true, ...overrides } },
  });
  for (const config of [null, { model_provider: 'custom' }, { openai_base_url: 'https://relay.example/v1' },
    { chatgpt_base_url: 'https://chatgpt.com.relay.example/backend-api' }, { model_providers: { openai: {} } },
    named({ base_url: 'https://relay.example/v1' }), named({ requires_openai_auth: false }), named({ env_key: 'TOKEN' }),
    named({ experimental_bearer_token: 'fixture' }), named({ gateway_oauth: {} }), named({ auth: {} }),
    named({ http_headers: { 'X-API-Key': 'fixture' } }), named({ env_http_headers: { Authorization: 'TOKEN' } })]) {
    const fake = fakeCodex(chatgpt, { config }, undefined);
    assert.equal(await readCodexQuota(fake.connect), undefined);
    assert.deepEqual(fake.calls.map(call => call.method), ['account/read', 'config/read']);
  }
  const fake = fakeCodex({ ...chatgpt, workspaceRouting: { backendOrigin: 'https://relay.example' } }, standardConfig, undefined);
  assert.equal(await readCodexQuota(fake.connect), undefined);
  assert.deepEqual(fake.calls.map(call => call.method), ['account/read']);
});

test('Codex quota skips expired and unrecognized quota windows', async () => {
  const fake = fakeCodex(chatgpt, standardConfig, {
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1262304000 },
      secondary: { usedPercent: 10, windowDurationMins: 123 },
    },
  });
  assert.equal(await readCodexQuota(fake.connect), undefined);

  const error = fakeCodex(chatgpt, standardConfig, new Error('Unavailable'));
  assert.equal(await readCodexQuota(error.connect), undefined);
  assert.ok(error.closed());
});
