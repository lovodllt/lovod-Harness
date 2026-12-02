import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

const frontendTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json',
};

async function serveFrontend(root, pathname, method, response) {
  const filename = pathname === '/' ? 'index.html' : pathname.slice(1);
  const type = Object.hasOwn(frontendTypes, extname(filename)) && frontendTypes[extname(filename)];
  const file = type && /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.[a-z0-9]+$/.test(filename)
    && await readFile(join(root, filename)).catch(() => undefined);
  if (!file) { json(response, 404, { error: '页面不存在。' }); return; }
  response.writeHead(200, { 'Content-Type': type, 'Content-Length': file.length });
  response.end(method === 'HEAD' ? undefined : file);
}

function combine(snapshot, connection, synced) {
  const remote = synced.snapshot;
  const online = synced.status === 'online';
  const device = remote?.devices.find(item => item.id === connection.id)
    ?? { id: connection.id, name: hostname(), local: false };
  const devices = [...(remote?.devices.filter(item => item.id !== device.id) ?? []).map(item => ({
    ...item, online: online && item.online, quotas: online && item.online ? item.quotas : undefined,
  })), { ...device, online: true, quotas: snapshot.quotas }];
  const quotas = Object.assign({}, ...devices.map(item => item.quotas));
  const tasks = [
    ...snapshot.tasks.map(task => ({ ...task, deviceId: device.id, deviceName: device.name, deviceOnline: true })),
    ...(remote?.tasks.filter(task => task.deviceId !== device.id) ?? []).map(task => ({
      ...task, deviceOnline: online && task.deviceOnline !== false,
    })),
  ];
  const tools = new Map(snapshot.tools.map(tool => [tool.id, tool]));
  for (const tool of remote?.tools ?? []) {
    const local = tools.get(tool.id);
    tools.set(tool.id, local ? { ...local, surfaces: [...new Set([...local.surfaces, ...tool.surfaces])] } : tool);
  }
  return { ...snapshot, devices, tasks, tools: [...tools.values()],
    quotas: Object.keys(quotas).length ? quotas : undefined, syncStatus: synced.status };
}

export async function openDesktopBoard(collector, paired, request = fetch, { hub, frontend } = {}) {
  let origin;
  let state;

  function refresh(connection) {
    if (state?.origin !== connection.origin || state?.id !== connection.id) {
      state = { ...connection, status: 'connecting', attemptedAt: 0 };
    }
    const current = state;
    if (!current.pending && Date.now() - current.attemptedAt >= 2200) {
      current.attemptedAt = Date.now();
      current.pending = (async () => {
        try {
          const result = await request(current.origin + '/api/v2/snapshot', {
            redirect: 'error', signal: AbortSignal.timeout(10_000),
          });
          if (!result.ok) throw new Error('Hub is unavailable');
          const snapshot = await result.json();
          if (!Array.isArray(snapshot.devices) || !Array.isArray(snapshot.tasks) || !Array.isArray(snapshot.tools)) {
            throw new Error('Hub response is incomplete');
          }
          current.snapshot = snapshot;
          current.status = 'online';
        } catch {
          current.status = 'offline';
        } finally {
          current.pending = undefined;
        }
      })();
    }
    return current;
  }

  const server = createServer(async (incoming, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    try {
      const path = incoming.url ?? '/';
      const url = new URL(path, origin);
      if (incoming.headers.host !== new URL(origin).host || !path.startsWith('/') || url.origin !== origin
        || incoming.headers['sec-fetch-site'] === 'cross-site') {
        json(response, 403, { error: '请在桌面看板内操作。' });
        return;
      }
      const post = incoming.method === 'POST';
      if ((post && incoming.headers.origin !== origin) || (!post && incoming.method !== 'GET' && incoming.method !== 'HEAD')) {
        json(response, 403, { error: '请在桌面看板内操作。' });
        return;
      }
      if (hub && !url.pathname.startsWith('/api/')) {
        if (post) json(response, 404, { error: '页面不存在。' });
        else await serveFrontend(frontend, url.pathname, incoming.method, response);
        return;
      }
      const connection = paired();
      if (!hub && incoming.method === 'GET' && url.pathname === '/api/v2/snapshot' && connection) {
        const synced = refresh(connection);
        const result = await request(collector + '/api/v2/snapshot', { redirect: 'error', signal: AbortSignal.timeout(8000) });
        if (!result.ok) throw new Error('Local collector is unavailable');
        json(response, 200, combine(await result.json(), connection, synced));
        return;
      }
      const taskId = /^\/api\/v2\/tasks\/([^/]+)\//.exec(url.pathname)?.[1];
      const remote = url.pathname.startsWith('/api/sync/') || (taskId && decodeURIComponent(taskId).includes('|'));
      const destination = hub ?? (remote ? connection?.origin : collector);
      const failure = remote ? '同步主机暂时不可用。' : '本机看板暂时不可用。';
      if (!destination) { json(response, 503, { error: failure }); return; }
      const headers = {};
      if (post) {
        headers.Origin = destination;
        headers['Sec-Fetch-Site'] = 'same-origin';
        for (const name of ['content-type', 'x-agent-lookout-action', 'x-board-settings', 'x-board-sync']) {
          if (typeof incoming.headers[name] === 'string') headers[name] = incoming.headers[name];
        }
      }
      const result = await request(destination + url.pathname + url.search, {
        method: incoming.method, headers, redirect: 'error', signal: AbortSignal.timeout(20_000),
        ...(post ? { body: incoming, duplex: 'half' } : {}),
      }).catch(() => undefined);
      if (!result) { json(response, 502, { error: failure }); return; }
      for (const name of ['content-type', 'content-disposition']) {
        const value = result.headers.get(name);
        if (value) response.setHeader(name, value);
      }
      response.writeHead(result.status);
      if (result.body) await pipeline(Readable.fromWeb(result.body), response);
      else response.end();
    } catch {
      if (response.headersSent) response.end();
      else json(response, 502, { error: '看板暂时无法读取任务。' });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  return { origin, close: () => { server.closeAllConnections(); server.close(); } };
}
