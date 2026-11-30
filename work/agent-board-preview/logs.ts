import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import * as zlib from 'node:zlib';
import { nodeIo, type ReadOnlyIo } from '../agent-lookout/src/collector/files/readOnlyIo.ts';
import { appHomeFor } from '../agent-lookout/src/collector/adapters/antigravity/app/index.ts';
import { threadIdOfRollout } from '../agent-lookout/src/collector/adapters/codex/rollouts.ts';
import { deepseekHarnessSessionsDirFor } from '../agent-lookout/src/collector/adapters/deepseek-harness/home.ts';
import { frameAt, FRAME_TEXT_MAX, zstdOf } from '../agent-lookout/src/collector/adapters/deepseek-harness/zstdFrames.ts';
import { sessionIdOf } from '../agent-lookout/src/collector/adapters/deepseek-harness/toSession.ts';
import { geminiCliSessionId } from '../agent-lookout/src/collector/adapters/gemini-cli/toSession.ts';
import type { Session, SourceId } from '../agent-lookout/src/core/sessions/session.ts';
import { CONVERSATION_USER_LIMIT, parseAntigravity, parseClaude, parseCodex, parseDsh, parseGeminiCli } from './activities.ts';
import { display, stripContext, time } from './traceFields.ts';
import { newStats, type Activity } from './types.ts';

export const TAIL_BYTES = 2 * 1024 * 1024;
const CONVERSATION_TAIL_BYTES = 24 * 1024 * 1024;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const decoder = zstdOf(zlib);
const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const logName = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;
const empty = (truncated = false): Activity => ({ depth: 'session-only', stats: newStats(), steps: [], truncated });

export async function decodeDshTail(bytes: Buffer, fromStart: boolean, budget = TAIL_BYTES) {
  if (!decoder) return { text: '', truncated: bytes.length > 0 };
  const frames: { start: number; end: number; size: number | null }[] = [];
  let start = bytes.indexOf(magic);
  let skipped = !fromStart || start !== 0;
  while (start >= 0) {
    const frame = frameAt(bytes, start);
    if (frame.kind !== 'frame') { skipped = true; start = bytes.indexOf(magic, start + 1); continue; }
    frames.push({ start, end: frame.end, size: frame.contentSize });
    if (frame.end === bytes.length) break;
    const next = bytes.indexOf(magic, frame.end);
    if (next !== frame.end) skipped = true;
    start = next;
  }
  const parts: Buffer[] = [];
  let length = 0;
  for (const frame of frames.reverse()) {
    if (length >= budget) { skipped = true; break; }
    if ((frame.size ?? 0) > FRAME_TEXT_MAX) { skipped = true; break; }
    try {
      const decoded = await decoder.frame(bytes.subarray(frame.start, frame.end), FRAME_TEXT_MAX);
      const keep = decoded.subarray(Math.max(0, decoded.length - (budget - length)));
      skipped ||= keep.length < decoded.length;
      parts.unshift(keep);
      length += keep.length;
    } catch { skipped = true; break; }
  }
  return { text: Buffer.concat(parts).toString('utf8'), truncated: skipped };
}

type Cached = { key: string; result: Promise<Activity> };
type Extra = { source: SourceId; id: string; path: string; updatedAt: number };
const parsers = { codex: parseCodex, 'claude-code': parseClaude, 'gemini-cli': parseGeminiCli, 'antigravity-cli': parseAntigravity, 'antigravity-app': parseAntigravity, 'deepseek-harness': parseDsh } as const;

export function createLogReader(env: NodeJS.ProcessEnv) {
  const files = new Map<string, string>();
  const rolloutWrites = new Map<string, number>();
  const desktopOrigins = new Map<string, Promise<boolean>>();
  const geminiByPath = new Map<string, { ino: number; id: string }>();
  const cache = new Map<string, Cached>();
  const headers = new Map<string, Promise<Session>>();
  const home = homedir();
  const appBrain = join(appHomeFor(env, home), 'brain');
  const cliBrain = join(resolve(env.AGENT_LOOKOUT_ANTIGRAVITY_HOME?.trim() || join(home, '.gemini', 'antigravity-cli')), 'brain');
  const claudeRoot = resolve(env.AGENT_LOOKOUT_CLAUDE_HOME?.trim() || env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude'), 'projects');
  const dshRoot = deepseekHarnessSessionsDirFor(env, home);
  let extras: Extra[] = [];
  let lastScan = -Infinity;

  const io: ReadOnlyIo = {
    ...nodeIo,
    async openRegular(path) {
      const file = await nodeIo.openRegular(path);
      const name = basename(path);
      const codexId = threadIdOfRollout(name);
      if (codexId) {
        const id = 'codex:' + codexId;
        if (files.get(id) === path || file.info.mtimeMs >= (rolloutWrites.get(id) ?? -Infinity)) {
          rolloutWrites.set(id, file.info.mtimeMs);
          files.set(id, path);
        }
      }
      else if (logName.test(name)) files.set(sessionIdOf(basename(dirname(path))), path);
      else if (name.startsWith('session-') && name.endsWith('.jsonl') && basename(dirname(path)) === 'chats') {
        const known = geminiByPath.get(path);
        if (known?.ino !== file.info.ino) {
          try {
            const first = Buffer.from(await file.read(0, Math.min(8192, file.info.size))).toString('utf8').split('\n', 1)[0];
            const parsed = JSON.parse(first);
            if (typeof parsed.sessionId === 'string') {
              const slug = basename(dirname(dirname(path)));
              const id = geminiCliSessionId(slug, parsed.sessionId);
              geminiByPath.set(path, { ino: file.info.ino, id });
              files.set(id, path);
              files.set(geminiCliSessionId(slug, parsed.sessionId, true), path);
            }
          } catch {}
        }
      }
      return file;
    },
  };

  async function locate(session: Session): Promise<string | undefined> {
    if (session.source === 'antigravity-cli' || session.source === 'antigravity-app') {
      const id = session.id.slice(session.source.length + 1);
      if (!UUID.test(id)) return;
      const folder = join(session.source === 'antigravity-cli' ? cliBrain : appBrain, id, '.system_generated', 'logs');
      const [full, compact] = await Promise.all(['transcript_full.jsonl', 'transcript.jsonl'].map(async name => {
        const path = join(folder, name);
        const info = await nodeIo.lstat(path).catch(() => undefined);
        return info?.kind === 'file' && info.size ? { path, info } : undefined;
      }));
      return full && (!compact || full.info.mtimeMs + 500 >= compact.info.mtimeMs) ? full.path : compact?.path;
    }
    return files.get(session.id);
  }

  async function read(session: Session, forConversation = false): Promise<Activity> {
    const parser = parsers[session.source as keyof typeof parsers];
    const path = parser ? await locate(session) : undefined;
    if (!path) return empty();
    const info = await nodeIo.lstat(path).catch(error => {
      if (error?.code === 'ENOENT') return undefined;
      throw error;
    });
    if (info?.kind !== 'file') return empty();
    const key = `${path}:${info.ino}:${info.mtimeMs}:${info.size}`;
    const cacheId = forConversation ? session.id + ':conversation' : session.id;
    const previous = cache.get(cacheId);
    if (previous?.key === key) return previous.result;
    const result = (async () => {
      const file = await nodeIo.openRegular(path);
      try {
        const readTail = async (limit: number) => {
          const offset = Math.max(0, file.info.size - limit);
          const startsAtLine = !offset || (await file.read(offset - 1, 1))[0] === 0x0a;
          const bytes = Buffer.from(await file.read(offset, file.info.size - offset));
          if (path.endsWith('.zstd')) {
            const tail = await decodeDshTail(bytes, offset === 0, limit);
            return { activity: parser!(tail.text, tail.truncated), clipped: tail.truncated };
          }
          const boundary = startsAtLine ? -1 : bytes.indexOf(0x0a);
          const text = !startsAtLine && boundary < 0 ? '' : bytes.subarray(boundary + 1).toString('utf8');
          return { activity: parser!(text, offset > 0), clipped: offset > 0 };
        };
        let result = await readTail(TAIL_BYTES);
        if (!forConversation) return result.activity;
        const hasEnough = () => (result.activity.conversation ?? []).filter(message => message.role === 'user').length >= CONVERSATION_USER_LIMIT;
        if (result.clipped && !hasEnough()) {
          result = await readTail(CONVERSATION_TAIL_BYTES);
        }
        return { ...result.activity, conversationClipped: result.clipped && !hasEnough() };
      } finally { await file.close(); }
    })();
    cache.delete(cacheId);
    cache.set(cacheId, { key, result });
    while (cache.size > 65) cache.delete(cache.keys().next().value!);
    try { return await result; } catch (error) { if (cache.get(cacheId)?.result === result) cache.delete(cacheId); throw error; }
  }

  async function dirs(parent: string, limit: number) {
    return (await readdir(parent, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).slice(0, limit).map(entry => entry.name);
  }
  async function info(path: string, source: SourceId, id: string): Promise<Extra | undefined> {
    const stat = await nodeIo.lstat(path).catch(() => undefined);
    if (stat?.kind === 'file') return { path, source, id, updatedAt: Math.floor(stat.mtimeMs) };
  }
  async function scan() {
    const entries: Extra[] = [];
    for (const id of (await dirs(appBrain, 600)).filter(name => UUID.test(name))) {
      const entry = await info(join(appBrain, id, '.system_generated', 'logs', 'transcript.jsonl'), 'antigravity-app', `antigravity-app:${id}`);
      if (entry) entries.push(entry);
    }
    for (const project of await dirs(claudeRoot, 300)) {
      const parent = join(claudeRoot, project);
      const names = await readdir(parent).catch(() => []);
      for (const name of names.slice(0, 800)) {
        if (!name.endsWith('.jsonl') || !UUID.test(name.slice(0, -6))) continue;
        const found = await info(join(parent, name), 'claude-code', `claude-code:${name.slice(0, -6)}`);
        if (found) entries.push(found);
      }
    }
    for (const project of await dirs(dshRoot, 240)) {
      const parent = join(dshRoot, project);
      for (const name of (await dirs(parent, 500)).filter(folder => folder.includes('session-'))) {
        const dir = join(parent, name);
        const logs = (await readdir(dir).catch(() => [])).filter(log => logName.test(log));
        const choices = (await Promise.all(logs.map(log => info(join(dir, log), 'deepseek-harness', sessionIdOf(name))))).filter((entry): entry is Extra => !!entry);
        choices.sort((left, right) => (Number(logName.exec(basename(right.path))?.[1]) || 0) - (Number(logName.exec(basename(left.path))?.[1]) || 0) || right.updatedAt - left.updatedAt);
        if (choices[0] && Number(logName.exec(basename(choices[0].path))?.[1] ?? '4') <= 4) entries.push(choices[0]);
      }
    }
    const ordered = entries.sort((left, right) => right.updatedAt - left.updatedAt);
    for (const entry of [...ordered].reverse()) files.set(entry.id, entry.path);
    return [...new Map([...ordered].reverse().map(entry => [entry.id, entry])).values()].sort((left, right) => right.updatedAt - left.updatedAt);
  }

  async function archived(entry: Extra): Promise<Session> {
    const key = `${entry.path}:${entry.updatedAt}`;
    const known = headers.get(key);
    if (known) return known;
    const result = (async () => {
      let cwd: string | null = null;
      let startedAt: number | null = null;
      let title: string | undefined;
      try {
        const file = await nodeIo.openRegular(entry.path);
        try {
          const bytes = Buffer.from(await file.read(0, Math.min(file.info.size, 32768)));
          let head = bytes.toString('utf8');
          if (entry.path.endsWith('.zstd')) {
            const frame = frameAt(bytes, 0);
            head = frame.kind === 'frame' && decoder ? (await decoder.frame(bytes.subarray(0, frame.end), 256 * 1024)).toString('utf8') : '';
          }
          for (const line of head.split('\n').slice(0, 24)) {
            let row;
            try { row = JSON.parse(line); } catch { continue; }
            cwd ??= display(row.cwd, 900) ?? null;
            startedAt ??= time(row.createdAt ?? row.timestamp ?? row.created_at) ?? null;
            if (row.type === 'USER_INPUT' && typeof row.content === 'string') title ??= display(stripContext(row.content), 110);
            if (row.type === 'user' && typeof row.message?.content === 'string') title ??= display(row.message.content, 110);
          }
        } finally { await file.close(); }
      } catch {}
      const project = cwd ? basename(cwd) : null;
      return { source: entry.source, id: entry.id, name: title ?? project ?? (entry.source === 'antigravity-app' ? 'Antigravity 会话' : entry.source === 'claude-code' ? 'Claude Code 会话' : 'DSH 会话'), status: 'unknown', surface: 'unknown', startedAt, lastWriteAt: entry.updatedAt, statusSince: null, cwd, project, links: {}, stale: true } satisfies Session;
    })();
    headers.set(key, result);
    while (headers.size > 130) headers.delete(headers.keys().next().value!);
    return result;
  }

  async function supplement(discovered: Session[]) {
    if (Date.now() - lastScan > 30_000) { extras = await scan(); lastScan = Date.now(); }
    const known = new Set(discovered.map(session => session.id));
    const recent = Date.now() - 14 * 86_400_000;
    const selected = extras.filter(entry => entry.updatedAt >= recent && !known.has(entry.id)).slice(0, 60);
    const normalized = await Promise.all(discovered.map(async session => {
      const path = session.source === 'codex' && session.surface === 'vscode' ? files.get(session.id) : undefined;
      if (!path) return session;
      let desktop = desktopOrigins.get(path);
      if (!desktop) {
        desktop = (async () => {
          const file = await nodeIo.openRegular(path);
          try {
            const bytes = await file.read(0, Math.min(file.info.size, 24 * 1024));
            const header = JSON.parse(Buffer.from(bytes).toString('utf8').split('\n', 1)[0]);
            return header.type === 'session_meta' && header.payload?.originator === 'codex_work_desktop';
          } finally { await file.close(); }
        })().catch(() => { desktopOrigins.delete(path); return false; });
        desktopOrigins.set(path, desktop);
        while (desktopOrigins.size > 150) desktopOrigins.delete(desktopOrigins.keys().next().value!);
      }
      return await desktop ? { ...session, surface: 'desktop' as const } : session;
    }));
    return [...normalized, ...await Promise.all(selected.map(archived))];
  }

  function sessionId(session: Session) {
    const id = session.id.slice(session.id.indexOf(':') + 1);
    if (session.source === 'gemini-cli') return id.split('.', 1)[0];
    const file = session.source === 'deepseek-harness' ? files.get(session.id) : undefined;
    return file ? basename(dirname(file)) : id;
  }

  return { io, read, supplement, sessionId };
}
