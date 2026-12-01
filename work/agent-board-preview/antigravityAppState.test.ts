import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Session } from '../agent-lookout/src/core/sessions/session.ts';
import { antigravityAppStates, applyAntigravityAppActivity, usableAntigravityTitle } from './antigravityAppState.ts';
import { newStats, type Activity } from './types.ts';

test('Antigravity reports a persisted terminal error and defers to newer work', async () => {
  const home = await mkdtemp(join(tmpdir(), 'lookout-antigravity-'));
  const id = '10000000-0000-4000-8000-000000000001';
  const session = { id: 'antigravity-app:' + id, source: 'antigravity-app', status: 'working' } as Session;
  const at = '2026-12-01 18:21:28.6425459+00:00';
  await mkdir(join(home, 'conversations'));
  const summaries = new DatabaseSync(join(home, 'conversation_summaries.db'));
  const conversation = new DatabaseSync(join(home, 'conversations', id + '.db'));
  try {
    summaries.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, status TEXT, not_fully_idle INT, step_count INT, last_modified_time TEXT)');
    summaries.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)').run(id, '', 'CASCADE_RUN_STATUS_IDLE', 0, 4, at);
    conversation.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INT, status INT, step_payload BLOB)');
    conversation.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)').run(3, 17, 3,
      Buffer.from('Agent execution terminated due to error.\nFAILED_PRECONDITION (code 400): User location is not supported for the API use.\x00'));

    const read = (input = session) => antigravityAppStates(home, [input]).get(session.id);
    const failure = read();
    assert.equal(failure?.status, 'failed');
    assert.equal(failure?.failure, 'HTTP 400 · User location is not supported for the API use.');
    const active: Activity = {
      steps: [{ id: 'older', at: Date.parse(at) - 1000, kind: 'tool', title: '生成图像', state: 'done' }],
      stats: newStats(), depth: 'full', truncated: false,
    };
    const result = applyAntigravityAppActivity(active, failure);
    assert.equal(result.outcome, 'failed');
    assert.equal(result.steps[0].at, Date.parse(at));
    assert.equal(result.steps[0].kind, 'error');
    assert.equal(read({ ...session, alive: false })?.status, undefined);

    conversation.exec('INSERT INTO steps VALUES (4, 14, 8, NULL)');
    assert.equal(read()?.status, undefined);
    summaries.exec("UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_RUNNING', not_fully_idle = 1, step_count = 5");
    assert.equal(read({ ...session, status: 'idle' })?.status, 'working');
    assert.equal(read({ ...session, status: 'needs-you' })?.status, undefined);
  } finally {
    conversation.close();
    summaries.close();
    await rm(home, { recursive: true, force: true });
  }
  assert.equal(usableAntigravityTitle(id), undefined);
  assert.equal(usableAntigravityTitle('损坏\uFFFD标题'), undefined);
  assert.equal(usableAntigravityTitle('手机竖屏壁纸'), '手机竖屏壁纸');
});
