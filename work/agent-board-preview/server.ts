import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { refusalFor } from '../agent-lookout/src/collector/handler.ts';
import { createApiSettings, SettingsError } from './apiSettings.ts';

const dist = fileURLToPath(new URL('../agent-board-web/dist', import.meta.url));
const port = process.env.BOARD_PORT ?? '4780';
if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error('BOARD_PORT 必须是 0 到 65535 的整数');
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.map': 'application/json',
};
const collector = new Worker(new URL('./collector.ts', import.meta.url));
const settings = createApiSettings();
const settingsPath = '/api/v2/settings/summarizer';
let snapshot: string | undefined;
let ready: () => void;
const initial = new Promise<void>(done => { ready = done; });
let serial = 0;
const pending = new Map<number, (value: { status: number; body: unknown }) => void>();
collector.on('message', ({ kind, body, serial, status }) => {
  if (kind === 'snapshot') { snapshot = JSON.stringify(body); ready(); }
  if (kind === 'unavailable') ready();
  if (kind === 'timeline') pending.get(serial)?.({ status, body });
});
collector.on('error', error => { console.error('Collector stopped:', error); process.exit(1); });

function json(response: ServerResponse, code: number, value: unknown, encoded = false) {
  response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(encoded ? value : JSON.stringify(value));
}

async function readSettingsBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16 * 1024) throw new SettingsError('配置请求过大。', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new SettingsError('设置格式不正确。'); }
}

async function apiSettings(request: IncomingMessage, response: ServerResponse, operation: 'save' | 'test' | 'models') {
  if (operation === 'save' && request.method === 'GET') {
    json(response, 200, await settings.read());
    return;
  }
  if (request.method !== 'POST') {
    response.setHeader('Allow', operation === 'save' ? 'GET, POST' : 'POST');
    json(response, 405, { error: 'method-not-allowed' });
    return;
  }
  if (request.headers.origin !== 'http://' + request.headers.host
    || request.headers['x-board-settings'] !== '1'
    || !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    json(response, 403, { error: '请在本机看板内操作。' });
    return;
  }
  const body = await readSettingsBody(request);
  if (operation === 'test') {
    json(response, 200, await settings.test(body));
    return;
  }
  if (operation === 'models') {
    json(response, 200, await settings.models(body));
    return;
  }
  const result = await settings.save(body);
  collector.postMessage({ kind: 'configure', config: result.runtime });
  json(response, 200, result.view);
}

async function timeline(id: string, limit: number) {
  await initial;
  return new Promise<{status: number; body: unknown}>(done => {
    const key = ++serial;
    const timer = setTimeout(() => {
      pending.delete(key);
      done({ status: 500, body: { error: '读取时间线超时' } });
    }, 8000);
    pending.set(key, value => { clearTimeout(timer); pending.delete(key); done(value); });
    collector.postMessage({ serial: key, id, limit });
  });
}

async function staticPage(response: ServerResponse, path: string) {
  const root = await realpath(dist).catch(() => undefined);
  if (!root) {
    response.writeHead(200, { 'Content-Type': mime['.html'] });
    response.end('<!doctype html><meta charset="utf-8"><title>AI 任务观察台</title><p>后端已启动；等待前端构建 work/agent-board-web/dist。</p>');
    return;
  }
  const candidate = resolve(root, '.' + path);
  if (candidate !== root && !candidate.startsWith(root + sep)) { response.writeHead(404).end(); return; }
  for (const file of [candidate, resolve(root, 'index.html')]) {
    const actual = await realpath(file).catch(() => undefined);
    if (!actual?.startsWith(root + sep)) continue;
    const body = await readFile(actual).catch(() => undefined);
    if (!body) continue;
    response.writeHead(200, { 'Content-Type': mime[extname(actual)] ?? 'application/octet-stream' });
    response.end(body);
    return;
  }
  response.writeHead(404).end();
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (refusalFor(request)) { json(response, 403, { error: 'forbidden' }); return; }
  try {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if ([settingsPath, settingsPath + '/test', settingsPath + '/models'].includes(url.pathname)) {
      const operation = url.pathname.endsWith('/models') ? 'models' : url.pathname.endsWith('/test') ? 'test' : 'save';
      await apiSettings(request, response, operation);
      return;
    }
    if (request.method !== 'GET') { response.setHeader('Allow', 'GET'); json(response, 405, { error: 'method-not-allowed' }); return; }
    if (url.pathname === '/api/v2/snapshot') {
      await initial;
      if (!snapshot) { json(response, 500, { error: '会话采集尚未就绪' }); return; }
      json(response, 200, snapshot, true);
      return;
    }
    const match = /^\/api\/v2\/tasks\/([^/]+)\/timeline$/.exec(url.pathname);
    if (match) {
      let id: string;
      try { id = decodeURIComponent(match[1]); } catch { json(response, 404, { error: 'not-found' }); return; }
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit !== null && /^\d+$/.test(rawLimit) ? Math.min(500, Math.max(1, Number(rawLimit))) : 150;
      const result = await timeline(id, limit);
      json(response, result.status, result.body);
      return;
    }
    const path = decodeURIComponent(url.pathname);
    if (path === '/api' || path.startsWith('/api/')) { json(response, 404, { error: 'not-found' }); return; }
    await staticPage(response, path);
  } catch (error) {
    if (!response.headersSent && error instanceof SettingsError) json(response, error.status, { error: error.message });
    else if (!response.headersSent) json(response, 500, { error: '读取请求失败' });
    else response.end();
  }
});
server.listen(Number(port), '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') console.log(`Agent Board v2: http://127.0.0.1:${address.port}/`);
});
