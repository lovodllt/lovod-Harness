import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createSessionMessages, type MessageMode } from './sessionMessages.ts';
import { messageDigest } from './traceFields.ts';

test('intervention queues an active thread once and updates only from matching turn evidence', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'board-intervention-'));
  const path = join(dir, 'messages.sqlite');
  const calls: [string, string, MessageMode][] = [];
  const send: Parameters<typeof createSessionMessages>[1] = async (id, text, mode) => {
    calls.push([id, text, mode]);
    return { state: 'queued' };
  };
  const thread = randomUUID();
  const task = { id: 'codex:' + thread, tool: 'codex', surface: '桌面端', status: 'working' } as const;
  const body = { requestId: randomUUID(), text: '继续测试\n记录结果', mode: 'resume' };
  const messages = createSessionMessages(path, send, async () => true);
  const reopened = createSessionMessages(path, send, async () => true);
  try {
    const [first, duplicate] = await Promise.all([messages.submit(task, body), messages.submit(task, body)]);
    assert.deepEqual(calls, [[thread, body.text, 'queue']]);
    assert.equal(first.id, duplicate.id);
    assert.equal((await reopened.submit(task, body)).state, 'queued');
    await assert.rejects(messages.submit(task, { ...body, text: '另一条消息' }), { status: 409 });
    await assert.rejects(messages.submit(task, { ...body, requestId: randomUUID() }), { status: 409 });
    assert.equal((await messages.list(task, {
      inputs: [{ digest: messageDigest(body.text), at: first.at - 1, turnId: 'old-turn' }],
      turns: [{ turnId: 'old-turn', outcome: 'completed' }],
    })).messages[0].state, 'queued');
    const inputs = [{ digest: messageDigest(body.text), at: first.at + 1, turnId: 'target-turn', messageId: 'user-line' }];
    const processing = (await messages.list(task, {
      inputs,
      turns: [{ turnId: 'another-turn', outcome: 'completed' }],
    })).messages[0];
    assert.equal(processing.state, 'processing');
    assert.equal(processing.conversationMessageId, 'user-line');
    assert.equal((await reopened.list(task, {
      inputs, turns: [{ turnId: 'target-turn', outcome: 'completed' }],
    })).messages[0].state, 'completed');
    await assert.rejects(messages.submit({ ...task, surface: '云端' }, { ...body, requestId: randomUUID() }), { status: 409 });
  } finally {
    reopened.close();
    messages.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('queued preview keeps attachment names and text together on an existing database', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'board-message-preview-'));
  const path = join(dir, 'messages.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL, digest TEXT NOT NULL, preview TEXT NOT NULL,
      mode TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, detail TEXT, turn_id TEXT
    )
  `);
  db.close();
  const task = { id: 'codex:' + randomUUID(), tool: 'codex', surface: '桌面端', status: 'working' } as const;
  const input = '检查材料。\n\n附件 notes.txt\n\n````\n长内容\n```\n````\n\n附件 outcome.md\n\n```\n对照结果\n```';
  const send: Parameters<typeof createSessionMessages>[1] = async (_id, text) => {
    assert.equal(text, input);
    return { state: 'queued' };
  };
  const messages = createSessionMessages(path, send, async () => true);
  const reopened = createSessionMessages(path, send, async () => true);
  try {
    const result = await messages.submit(task, {
      requestId: randomUUID(), text: input, mode: 'queue', images: ['data:image/png;base64,iVBORw0KGgo='],
    });
    assert.equal(result.text, '检查材料。');
    assert.deepEqual(result.files, [{ name: 'notes.txt' }, { name: 'outcome.md' }]);
    assert.deepEqual(result.images, [null]);
    const [queued] = (await reopened.list(task)).messages;
    assert.deepEqual(queued, { ...result, conversationMessageId: undefined });
  } finally {
    reopened.close();
    messages.close();
    await rm(dir, { recursive: true, force: true });
  }
});
