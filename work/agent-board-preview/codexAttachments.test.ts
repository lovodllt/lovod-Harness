import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCodexAdapter } from '../agent-lookout/src/collector/adapters/codex/index.ts';
import { createLogReader } from './logs.ts';

test('a user side chat is tracked independently and catches updates to the same attached rollout', async () => {
  const home = await mkdtemp(join(tmpdir(), 'lookout-attached-'));
  const at = Date.now() - 8_000;
  const day = new Date(at).toISOString().slice(0, 10);
  const folder = join(home, 'sessions', ...day.split('-'));
  const locks = join(home, 'thread-writer-locks');
  const parent = randomUUID(), child = randomUUID(), helper = randomUUID();
  const name = '关联会话';
  const row = (n: number, type: string, payload: object) => JSON.stringify({ timestamp: new Date(at + n * 100).toISOString(), ordinal: n, type, payload }) + '\n';
  try {
    await mkdir(folder, { recursive: true });
    await mkdir(locks);
    const file = (id: string) => join(folder, `rollout-${day}T10-12-00-${id}.jsonl`);
    const meta = (id: string, extra = {}) => row(0, 'session_meta', {
      id, cwd: home, source: 'vscode', originator: 'Codex Desktop', cli_version: '0.172.0',
      timestamp: new Date(at).toISOString(), ...extra,
    });
    const start = (turnId: string) => row(1, 'event_msg', { type: 'task_started', turn_id: turnId });
    await writeFile(file(parent), meta(parent) + start('root') + row(5, 'event_msg', {
      type: 'task_complete', turn_id: 'root', last_agent_message: '原会话回复',
    }));
    await writeFile(file(child), meta(child, { attached_thread: true, forked_from_id: parent }) + start('side') +
      row(2, 'event_msg', { type: 'user_message', message: '关联会话请求' }));
    await writeFile(file(helper), meta(helper, { attached_thread: true, forked_from_id: parent, thread_source: 'subagent' }) + start('helper'));
    await writeFile(join(locks, child + '.lock'), '');
    await writeFile(join(home, 'session_index.jsonl'), JSON.stringify({ id: child, thread_name: name }) + '\n');
    const env = { AGENT_LOOKOUT_CODEX_HOME: home };
    const logs = createLogReader(env);
    const adapter = createCodexAdapter({ env, io: logs.io });
    const key = 'codex:' + child;
    let discovered = await adapter.poll();
    assert.ok(!discovered.sessions.some(session => session.id === key));
    let sessions = await logs.supplement(discovered.sessions);
    let side = sessions.find(session => session.id === key);
    assert.equal(side?.name, name);
    assert.equal(side?.status, 'working');
    assert.ok(side && 'attachedTo' in side);
    assert.equal(side.attachedTo, 'codex:' + parent);
    assert.ok(!sessions.some(session => session.id === 'codex:' + helper));
    await appendFile(file(child), row(3, 'event_msg', { type: 'agent_message', message: '关联会话新回复' }) +
      row(4, 'event_msg', { type: 'task_complete', turn_id: 'side' }));
    discovered = await adapter.poll();
    sessions = await logs.supplement(discovered.sessions);
    side = sessions.find(session => session.id === key);
    assert.equal(side?.status, 'idle');
    const activity = await logs.read(side!, 6);
    assert.equal(activity.conversation?.at(-1)?.text, '关联会话新回复');
    assert.ok(!activity.conversation?.some(message => message.text === '原会话回复'));
  } finally { await rm(home, { recursive: true, force: true }); }
});
