import { realpath, stat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import WebSocket from 'ws';

const codexHome = () => resolve(process.env.CODEX_HOME?.trim() || resolve(homedir(), '.codex'));
export const usesLocalCodexHome = () => !process.env.AGENT_LOOKOUT_CODEX_HOME?.trim()
  || resolve(process.env.AGENT_LOOKOUT_CODEX_HOME) === codexHome();

async function controlSocket() {
  if (!usesLocalCodexHome()) throw new Error('Configured logs belong to a different Codex home');
  const socket = await realpath(resolve(codexHome(), 'app-server-control/app-server-control.sock'));
  if (!(await stat(socket)).isSocket()) throw new Error('Codex control socket unavailable');
  return socket;
}

export async function localCodexAvailable() {
  try { await controlSocket(); return true; } catch { return false; }
}

export type RpcId = string | number;
export type CodexEvent = { method: string; id?: RpcId; params?: any };

export class CodexRpcError extends Error {
  constructor(message: string) { super(message); }
}

export async function connectCodex(onEvent?: (event: CodexEvent) => void, onClose?: () => void) {
  const socket = await controlSocket();
  const ws = new WebSocket('ws://localhost/', {
    createConnection: () => createConnection(socket), handshakeTimeout: 1500, maxPayload: 16 * 1024 * 1024, perMessageDeflate: false,
  });
  let serial = 0;
  const pending = new Map<number, (response: any, error?: Error) => void>();
  const failPending = (error: Error) => {
    for (const finish of pending.values()) finish(undefined, error);
    pending.clear();
  };
  ws.on('error', failPending);
  ws.on('close', () => { failPending(new Error('Codex connection closed')); onClose?.(); });
  ws.on('message', raw => {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (typeof message.method === 'string') { onEvent?.(message); return; }
    pending.get(message.id)?.(message);
  });
  async function write(value: unknown) {
    await new Promise<void>((done, fail) => {
      if (ws.readyState !== WebSocket.OPEN) { fail(new Error('Codex connection is unavailable')); return; }
      ws.send(JSON.stringify(value), error => error ? fail(error) : done());
    });
  }
  function request<T>(method: string, params: unknown, timeout = 3000): Promise<T> {
    return new Promise((done, fail) => {
      const id = ++serial;
      const finish = (result: any, error?: Error) => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        if (error) fail(error);
        else if (result.error) fail(new CodexRpcError(String(result.error.message ?? 'Codex rejected the request')));
        else done(result.result as T);
      };
      const timer = setTimeout(() => finish(undefined, new Error('Codex request timed out')), timeout);
      pending.set(id, finish);
      void write({ id, method, params }).catch(error => finish(undefined, error));
    });
  }
  try {
    await new Promise<void>((done, fail) => { ws.once('open', done); ws.once('error', fail); });
    const init = await request<{ codexHome?: string }>('initialize', {
      clientInfo: { name: 'lovod_harness', title: 'lovod-Harness', version: '0.1.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    if (init?.codexHome !== codexHome()) throw new Error('Codex server uses a different home');
    await write({ method: 'initialized' });
    return { request, answer: (id: RpcId, result: unknown) => write({ id, result }), close: () => ws.terminate() };
  } catch (error) {
    ws.terminate();
    throw error;
  }
}

export type CodexConnection = Awaited<ReturnType<typeof connectCodex>>;
