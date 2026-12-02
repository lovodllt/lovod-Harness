import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNoticeTracker, defaultNoticePreferences, noticePreferences } from './sessionNotices.mjs';

const task = { id: 'remote:task', deviceId: 'remote', title: '会话' };
const question = { ...task, questionKey: 'first' };
const completed = endedAt => ({ ...task, turn: { endedAt }, turnOutcome: 'done' });

test('notification settings default to disabled and retain individual choices', () => {
  assert.deepEqual(noticePreferences(null), defaultNoticePreferences);
  assert.deepEqual(noticePreferences({ enabled: false, question: false, completed: true }),
    { enabled: false, question: false, completed: true });
});

test('question notices skip history, duplicates, and permission requests', () => {
  const read = createNoticeTracker();
  assert.deepEqual(read([question]), []);
  assert.deepEqual(read([question]), []);
  assert.deepEqual(read([{ ...task, waiting: { reason: 'permission' } }]), []);
  assert.deepEqual(read([question]), []);
  assert.deepEqual(read([{ ...question, questionKey: 'second' }]),
    [{ taskId: task.id, title: task.title, kind: 'question' }]);
});

test('completion notices require a successful new turn and survive reconnection', () => {
  const read = createNoticeTracker();
  assert.deepEqual(read([completed(100)], 200), []);
  assert.deepEqual(read([{ ...completed(250), turnOutcome: 'failed' }], 300), []);
  assert.deepEqual(read([{ ...completed(350), turnOutcome: 'aborted' }], 400), []);
  assert.deepEqual(read([{ ...completed(500), deviceOnline: false }], 500), []);
  assert.deepEqual(read([completed(500)], 600), [{ taskId: task.id, title: task.title, kind: 'completed' }]);
  assert.deepEqual(read([completed(500)], 700), []);
  assert.deepEqual(read([completed(500), { ...completed(500), id: 'remote:older' }], 800), []);
  assert.deepEqual(read([completed(500), { ...completed(850), id: 'remote:new' }], 900),
    [{ taskId: 'remote:new', title: task.title, kind: 'completed' }]);
});
