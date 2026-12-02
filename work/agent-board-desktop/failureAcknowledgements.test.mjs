import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { failureAcknowledgements } from './failureAcknowledgements.mjs';

test('failure acknowledgements serialize updates and survive a new desktop instance', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lovod-failures-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = failureAcknowledgements(dir);
  assert.deepEqual(await store.read(), {});

  await Promise.all([store.mark('codex:one', 100), store.mark('gemini:two', 200), store.mark('codex:one', 300)]);
  assert.deepEqual(await failureAcknowledgements(dir).read(), { 'codex:one': 300, 'gemini:two': 200 });
  await assert.rejects(store.mark('', 100), TypeError);
  await assert.rejects(store.mark('codex:bad', NaN), TypeError);
});

test('failure acknowledgement storage keeps only the latest valid entries', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lovod-failures-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = Object.fromEntries(Array.from({ length: 1025 }, (_, index) => [`codex:${index}`, index]));
  state['codex:invalid'] = 'NaN';
  await writeFile(join(dir, 'viewed-failures.json'), JSON.stringify(state));
  const store = failureAcknowledgements(dir);

  const before = await store.read();
  assert.equal(Object.keys(before).length, 1024);
  assert.equal(before['codex:0'], undefined);
  assert.equal(before['codex:invalid'], undefined);
  await store.mark('codex:new', 2000);
  const after = await store.read();
  assert.equal(Object.keys(after).length, 1024);
  assert.equal(after['codex:1'], undefined);
  assert.equal(after['codex:new'], 2000);
});
