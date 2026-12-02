import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { openDesktopBoard } from './desktopBoard.mjs';

test('desktop serves its bundled UI while the existing local hub keeps handling APIs', async t => {
  const frontend = await mkdtemp(join(tmpdir(), 'lookout-desktop-'));
  await mkdir(join(frontend, 'assets'));
  await writeFile(join(frontend, 'index.html'), 'new desktop page');
  await writeFile(join(frontend, 'assets', 'index-smoke.js'), 'console.log(1);');
  t.after(() => rm(frontend, { recursive: true, force: true }));
  const hub = 'http://127.0.0.1:4781';
  const board = await openDesktopBoard('http://127.0.0.1:4780', () => undefined,
    async (url, options) => Response.json({ url, origin: options.headers.Origin }), { hub, frontend });
  t.after(board.close);
  assert.equal(await (await fetch(board.origin + '/')).text(), 'new desktop page');
  const asset = await fetch(board.origin + '/assets/index-smoke.js');
  assert.equal(asset.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(await asset.text(), 'console.log(1);');
  const path = '/api/v2/tasks/local%7Ccodex%3Asession/messages';
  assert.deepEqual(await (await fetch(board.origin + path)).json(), { url: hub + path });
  const post = await fetch(board.origin + path, { method: 'POST', headers: { Origin: board.origin }, body: '{}' });
  assert.deepEqual(await post.json(), { url: hub + path, origin: hub });
});

test('desktop shows local tasks while connecting and combines them with each remote computer once', async t => {
  const collector = 'http://127.0.0.1:4780';
  const paired = { id: 'pc', origin: 'https://lookout.example' };
  const calls = [];
  let now = Date.now();
  const localQuota = { updatedAt: now, weekly: { remainingPct: 61 } };
  const remoteQuota = { updatedAt: now, fiveHour: { remainingPct: 35 } };
  const local = {
    tasks: [{ id: 'codex:live', title: 'Local title' }],
    tools: [{ id: 'codex', surfaces: ['CLI'] }],
    quotas: { codex: localQuota },
  };
  const remote = {
    devices: [{ id: 'local', name: 'Linux', online: true, quotas: { codex: remoteQuota, gemini: remoteQuota } },
      { id: 'pc', name: 'Windows', online: true, quotas: { claude: remoteQuota } }],
    tasks: [{ id: 'local|codex:other', deviceId: 'local', deviceName: 'Linux' }, { id: 'pc|codex:live', deviceId: 'pc', title: 'Old title' }],
    tools: [{ id: 'codex', surfaces: ['桌面端'] }, { id: 'gemini', surfaces: ['CLI'] }],
  };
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
  assert.deepEqual(combined.quotas, { codex: localQuota, gemini: remoteQuota });
  assert.deepEqual(combined.devices.at(-1).quotas, { codex: localQuota });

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
  assert.deepEqual(offline.quotas, { codex: localQuota });
});
