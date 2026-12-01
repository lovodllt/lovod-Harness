import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktopDictation } from './dictation.mjs';

test('Linux dictation only starts an enabled, running Myna and persists the preference', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lookout-dictation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [];
  let running = false;
  const options = {
    platform: 'linux',
    command: async (name, args) => {
      calls.push([name, ...args]);
      return { stdout: running ? '(true,)\n' : '(false,)\n' };
    },
  };
  const dictation = desktopDictation(directory, options);
  assert.deepEqual(await dictation.status(), { provider: 'myna', available: false, enabled: false });
  await assert.rejects(dictation.setEnabled(true), /暂不可用/);
  running = true;
  await assert.rejects(dictation.start(), /请先在会话设置/);
  await dictation.setEnabled(true);
  const reopened = desktopDictation(directory, options);
  assert.deepEqual(await reopened.status(), { provider: 'myna', available: true, enabled: true });
  await reopened.start();
  assert.deepEqual(calls.at(-1), [
    'gdbus', 'call', '--session', '--dest', 'com.canonical.Myna.Dictation', '--object-path',
    '/com/canonical/Myna/Dictation', '--method', 'com.canonical.Myna.Dictation.Toggle',
  ]);
  running = false;
  await reopened.setEnabled(false);
  await assert.rejects(reopened.start(), /请先在会话设置/);
});
