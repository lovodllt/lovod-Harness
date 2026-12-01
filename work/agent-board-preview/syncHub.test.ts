import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import WebSocket from 'ws';

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

test('the read-only listener exposes task data and blocks controls, pairing and WebSockets', { timeout: 15_000 }, async () => {
  const task = { id: 'codex:test', tool: 'codex', title: 'Test task', status: 'working', updatedAt: Date.now() };
  const conversation = [{ role: 'user', text: 'Test message' }];
  const board = createServer((request, response) => {
    if (request.url === '/') { response.end('LOVOD-Lookout'); return; }
    response.setHeader('Content-Type', 'application/json');
    const body = request.url === '/api/v2/snapshot'
      ? { tasks: [task], tools: [], summarizer: { mode: 'rules' } }
      : request.url?.endsWith('/messages') ? { conversation, messages: [{ text: 'Queued text' }], mode: 'queue', controls: {} }
      : { steps: [{ title: 'Test step' }] };
    response.end(JSON.stringify(body));
  });
  const hubReservation = createServer();
  const viewReservation = createServer();
  const [boardPort, hubPort, viewPort] = await Promise.all([listen(board), listen(hubReservation), listen(viewReservation)]);
  await Promise.all([hubReservation, viewReservation].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  const scratch = await mkdtemp(join(tmpdir(), 'lookout-sync-hub-'));
  const child = spawn(process.execPath, ['--experimental-transform-types', fileURLToPath(new URL('./syncHub.ts', import.meta.url))], {
    env: {
      ...process.env, BOARD_SYNC_BOARD: 'http://127.0.0.1:' + boardPort, BOARD_SYNC_PORT: String(hubPort),
      BOARD_SYNC_VIEW_PORT: String(viewPort), BOARD_SYNC_URL: '', BOARD_SYNC_ALIASES: '',
      BOARD_SYNC_STATE: join(scratch, 'devices.json'), BOARD_SYNC_BUNDLE: '',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr!.on('data', chunk => stderr += String(chunk));
  const view = 'http://127.0.0.1:' + viewPort;
  const hub = 'http://127.0.0.1:' + hubPort;
  const request = (base: string, path: string, options?: RequestInit) => fetch(base + path, {
    ...options, signal: AbortSignal.timeout(2000),
  });
  let remote: WebSocket | undefined;
  try {
    let snapshot;
    for (let attempt = 0; attempt < 60 && child.exitCode === null; attempt++) {
      const response = await request(view, '/api/v2/snapshot').catch(() => undefined);
      if (response?.ok) snapshot = await response.json();
      if (snapshot?.tasks?.length) break;
      await delay(50);
    }
    assert.equal(snapshot?.readOnly, true, stderr);
    assert.equal(snapshot?.tasks[0]?.id, 'local|codex:test', stderr);
    const taskPath = '/api/v2/tasks/' + encodeURIComponent(snapshot.tasks[0].id);
    assert.equal(await (await request(view, '/')).text(), 'LOVOD-Lookout');
    assert.deepEqual((await (await request(view, taskPath + '/timeline')).json()).steps, [{ title: 'Test step' }]);
    assert.deepEqual(await (await request(view, taskPath + '/messages')).json(), {
      conversation, messages: [], reason: '当前入口仅支持查看。',
    });
    assert.equal((await (await request(hub, taskPath + '/messages')).json()).mode, 'queue');
    for (const path of ['/api/sync/pair', taskPath + '/messages', '/api/v2/settings/summarizer']) {
      assert.equal((await request(view, path, { method: 'POST' })).status, 405);
    }
    for (const path of ['/api/sync/devices', '/api/sync/download', '/api/v2/settings/summarizer']) {
      assert.equal((await request(view, path)).status, 404);
    }
    const socket = new WebSocket(view.replace('http:', 'ws:') + '/api/sync/agent');
    await assert.rejects(once(socket, 'open'), /Unexpected server response: 404/);

    const pairing = await request(hub, '/api/sync/pair', { method: 'POST', headers: {
      Origin: hub, 'Content-Type': 'application/json', 'X-Board-Sync': '1',
    }, body: '{}' });
    assert.equal(pairing.status, 200);
    const { code } = await pairing.json();
    remote = new WebSocket(hub.replace('http:', 'ws:') + '/api/sync/agent');
    await once(remote, 'open');
    const welcomed = once(remote, 'message');
    remote.send(JSON.stringify({ type: 'hello', code, name: 'Legacy collector' }));
    const [welcomeRaw] = await welcomed;
    const { id: registeredId } = JSON.parse(String(welcomeRaw));
    const legacySteps = Array.from({ length: 100 }, (_, index) => ({
      id: String(index), at: Date.now(), title: '运行命令', state: 'done', kind: 'command', output: '输出'.repeat(70),
    }));
    remote.on('message', raw => {
      const message = JSON.parse(String(raw));
      if (message.type !== 'request') return;
      remote?.send(JSON.stringify({ type: 'reply', id: message.id, reply: { status: 200, type: 'application/json',
        body: Buffer.from(JSON.stringify({ id: task.id, steps: legacySteps, truncated: false })).toString('base64'),
      } }));
    });
    remote.send(JSON.stringify({ type: 'snapshot', snapshot: { tasks: [task], tools: [], summarizer: { mode: 'rules' } } }));
    const remoteId = registeredId + '|' + task.id;
    for (let attempt = 0; attempt < 20; attempt++) {
      const data = await (await request(hub, '/api/v2/snapshot')).json();
      if (data.tasks.some((entry: { id: string }) => entry.id === remoteId)) break;
      await delay(30);
    }
    const limited = await request(hub, '/api/v2/tasks/' + encodeURIComponent(remoteId) + '/timeline?maxBytes=16384');
    assert.equal(limited.status, 200);
    const result = await limited.json();
    assert.equal(result.limitedByLength, true);
    assert.equal(result.steps[0].id, legacySteps[0].id);
    assert.ok(Buffer.byteLength(JSON.stringify(result.steps)) <= 16384);
  } finally {
    remote?.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
    board.closeAllConnections();
    await new Promise<void>(resolve => board.close(() => resolve()));
    await rm(scratch, { recursive: true, force: true });
  }
});
