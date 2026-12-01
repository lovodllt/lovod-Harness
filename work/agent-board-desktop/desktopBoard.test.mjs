import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { openDesktopBoard } from './desktopBoard.mjs';

test('desktop shows local tasks while connecting and combines them with each remote computer once', async t => {
  const collector = 'http://127.0.0.1:4780';
  const paired = { id: 'pc', origin: 'https://lookout.example' };
  const calls = [];
  const local = {
    tasks: [{ id: 'codex:live', title: 'Local title' }],
    tools: [{ id: 'codex', surfaces: ['CLI'] }],
  };
  const remote = {
    devices: [{ id: 'local', name: 'Linux', online: true }, { id: 'pc', name: 'Windows', online: true }],
    tasks: [{ id: 'local|codex:other', deviceId: 'local', deviceName: 'Linux' }, { id: 'pc|codex:live', deviceId: 'pc', title: 'Old title' }],
    tools: [{ id: 'codex', surfaces: ['桌面端'] }, { id: 'gemini', surfaces: ['CLI'] }],
  };
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let settle;
  let remoteSnapshot = new Promise(resolve => { settle = resolve; });
  const board = await openDesktopBoard(collector, () => paired, async (url, options) => {
    calls.push({ url, options });
    if (url === collector + '/api/v2/snapshot') return Response.json(local);
    if (url === paired.origin + '/api/v2/snapshot') return remoteSnapshot;
    if (url === collector + '/') return new Response('bundled page', { headers: { 'content-type': 'text/html' } });
    if (options.method === 'POST') {
      for await (const _chunk of options.body) { /* drain the forwarded request */ }
    }
    return Response.json({ url });
  });
  t.after(board.close);
  const fromBoard = (path, options) => fetch(board.origin + path, options);
  assert.equal(await (await fromBoard('/')).text(), 'bundled page');
  const snapshot = async () => (await fromBoard('/api/v2/snapshot')).json();

  const connecting = await snapshot();
  assert.equal(connecting.syncStatus, 'connecting');
  assert.deepEqual(connecting.tasks.map(task => task.id), ['codex:live']);
  settle(Response.json(remote));
  await setImmediate();

  const combined = await snapshot();
  assert.equal(combined.syncStatus, 'online');
  assert.deepEqual(combined.tasks.map(task => task.id), ['codex:live', 'local|codex:other']);
  assert.deepEqual(combined.tasks.map(task => task.deviceName), ['Windows', 'Linux']);
  assert.deepEqual(combined.tools[0].surfaces, ['CLI', '桌面端']);

  const localTimeline = '/api/v2/tasks/codex%3Alive/timeline';
  const remoteMessages = '/api/v2/tasks/local%7Ccodex%3Aother/messages';
  assert.equal((await (await fromBoard(localTimeline)).json()).url, collector + localTimeline);
  assert.equal((await (await fromBoard(remoteMessages)).json()).url, paired.origin + remoteMessages);
  assert.equal((await fromBoard(remoteMessages, { method: 'POST', body: '{}' })).status, 403);
  assert.ok((await fromBoard(remoteMessages, {
    method: 'POST', body: '{}',
    headers: { Origin: board.origin, 'Content-Type': 'application/json', 'X-Agent-Lookout-Action': 'board-session-message' },
  })).ok);
  assert.equal(calls.at(-1).options.headers.Origin, paired.origin);

  now += 3000;
  remoteSnapshot = Promise.resolve(new Response(null, { status: 503 }));
  const offline = await snapshot();
  assert.equal(offline.syncStatus, 'offline');
  assert.deepEqual(offline.tasks.map(task => task.deviceOnline), [true, false]);
});
