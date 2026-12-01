import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canMigrateSyncUrl, compactSnapshot, requestTask, taskRoute } from './syncProtocol.ts';

test('sync snapshot shares progress while deferring chat and local file context', () => {
  const result = compactSnapshot({
    tools: [{ id: 'codex', name: 'Codex', surfaces: ['CLI'], counts: {} }],
    tasks: [{
      id: 'codex:same-id', tool: 'codex', surface: 'CLI', title: 'Tests', status: 'working', updatedAt: 1,
      attachedTo: 'codex:parent',
      stage: { source: 'rules', task: '跑测试', progress: '已通过三组', raw: 'private' },
      goal: 'private goal', lastMessage: { text: 'private chat' }, cwd: '/private',
      current: { command: 'private command' }, waiting: { reason: 'question', text: 'private question' },
    }],
  });
  assert.deepEqual(result.tasks[0].stage, { source: 'rules', task: '跑测试', progress: '已通过三组', at: undefined });
  for (const key of ['goal', 'lastMessage', 'cwd', 'current']) assert.ok(!Object.hasOwn(result.tasks[0], key));
  assert.deepEqual(result.tasks[0].waiting, { reason: 'question' });
  assert.equal(result.tasks[0].attachedTo, 'codex:parent');
});

test('a sync connector accepts only explicit local task routes', async () => {
  assert.deepEqual(taskRoute('/api/v2/tasks/codex%3Aone/messages'), { id: 'codex:one', detail: 'messages', search: '' });
  assert.equal(taskRoute('//outside.example/api/v2/tasks/codex%3Aone/messages'), undefined);
  await assert.rejects(requestTask('http://127.0.0.1:4780', { method: 'POST', path: '/api/v2/settings/summarizer', body: '{}' }), { status: 404 });
  await assert.rejects(requestTask('http://127.0.0.1:4780', { method: 'POST', path: '/api/v2/tasks/codex%3Aone/timeline', body: '{}' }), { status: 404 });
});

test('an existing registration can only migrate to an HTTPS host in the same tailnet on the same port', () => {
  const old = new URL('https://old.tail123.ts.net');
  assert.equal(canMigrateSyncUrl(old, new URL('https://new.tail123.ts.net')), true);
  for (const address of ['https://new.tail456.ts.net', 'https://new.example.com', 'http://new.tail123.ts.net', 'https://new.tail123.ts.net:8443']) {
    assert.equal(canMigrateSyncUrl(old, new URL(address)), false);
  }
});
