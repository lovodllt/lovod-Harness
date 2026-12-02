import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { SYNC_DEVICE_REMOVED } from './syncProtocol.ts';

test('an interrupted connector retries with its saved registration and stops on removal', { timeout: 14_000 }, async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'lookout-sync-agent-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ tasks: [], tools: [], summarizer: { mode: 'rules' } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const state = join(scratch, 'registration.json');
  const registration = { url: origin, id: '01234567-0123-0123-0123-012345678901', secret: 'a'.repeat(64) };
  await writeFile(state, JSON.stringify(registration));
  const hub = new WebSocketServer({ server, path: '/api/sync/agent' });
  t.after(async () => {
    for (const socket of hub.clients) socket.terminate();
    hub.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const snapshots: number[] = [];
  const greetings: unknown[] = [];
  let attempts = 0;
  hub.on('connection', socket => {
    const attempt = ++attempts;
    socket.on('message', raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'hello') {
        greetings.push({ id: message.id, secret: message.secret, code: message.code });
        socket.send(JSON.stringify({ type: 'welcome', id: registration.id }));
      }
      if (message.type === 'snapshot') {
        snapshots.push(attempt);
        socket.close(1008, attempt === 1 ? 'Invalid device message' : SYNC_DEVICE_REMOVED);
      }
    });
  });

  const child = spawn(process.execPath, ['--experimental-transform-types', fileURLToPath(new URL('./syncAgent.ts', import.meta.url))], {
    env: {
      ...process.env, BOARD_SYNC_BOARD: origin, BOARD_SYNC_AGENT_STATE: state,
      BOARD_SYNC_TAILSCALE: '', BOARD_SYNC_MIGRATE_URL: '',
    },
    stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
  });
  let stderr = '';
  child.stderr!.on('data', chunk => { stderr += String(chunk); });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  const [code] = await once(child, 'close', { signal: AbortSignal.timeout(12_000) });
  assert.equal(code, 1, stderr);
  assert.deepEqual(snapshots, [1, 2], stderr);
  assert.deepEqual(greetings, Array.from({ length: 2 }, () => ({
    id: registration.id, secret: registration.secret, code: undefined,
  })));
  assert.equal(await readFile(state, 'utf8'), JSON.stringify(registration));
  assert.match(stderr, /WebSocket 1008 Invalid device message/);
  assert.match(stderr, /配对失效/);
});
