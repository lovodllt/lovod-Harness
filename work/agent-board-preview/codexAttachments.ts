import { join } from 'node:path';
import { createRolloutReader } from '../agent-lookout/src/collector/adapters/codex/rolloutFile.ts';
import { codexSession, lastActivity } from '../agent-lookout/src/collector/adapters/codex/toSession.ts';
import { readWriterLocks, WRITER_LOCK_DIR } from '../agent-lookout/src/collector/adapters/codex/writerLocks.ts';
import { codexLiveness, isCodexSessionSource } from '../agent-lookout/src/core/mapping/codexMapping.ts';
import { nodeIo, type OpenFile } from '../agent-lookout/src/collector/files/readOnlyIo.ts';
import { HISTORY_AVAILABLE_MS } from './sessionVisibility.ts';
import type { BoardSession } from './types.ts';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
type Attachment = { threadId: string; parentId: string };

export function createCodexAttachmentReader(home: string, readNames: () => Promise<Map<string, string>>) {
  const seen = new Map<string, number>();
  const attachments = new Map<string, Attachment>();
  const reader = createRolloutReader(nodeIo);

  async function remember(path: string, threadId: string, file: OpenFile) {
    if (seen.get(path) === file.info.ino) return;
    attachments.delete(path);
    try {
      const head = Buffer.from(await file.read(0, Math.min(file.info.size, 64 * 1024))).toString('utf8');
      const end = head.indexOf('\n');
      if (end < 0) return;
      const record = JSON.parse(head.slice(0, end));
      seen.set(path, file.info.ino);
      if (record?.type !== 'session_meta') return;
      const meta = record.payload;
      const parent = meta?.forked_from_id;
      if (meta?.attached_thread !== true || typeof meta.id !== 'string' || meta.id.toLowerCase() !== threadId || typeof parent !== 'string'
        || !uuid.test(parent) || parent.toLowerCase() === threadId || !isCodexSessionSource(meta.source, {
          parentThreadId: meta.parent_thread_id, threadSource: meta.thread_source,
        })) return;
      attachments.set(path, { threadId, parentId: parent.toLowerCase() });
    } catch {}
  }

  async function inspect(path: string, threadId: string) {
    const info = await nodeIo.lstat(path).catch(() => undefined);
    if (info?.kind !== 'file' || seen.get(path) === info.ino) return;
    const file = await nodeIo.openRegular(path).catch(() => undefined);
    if (!file) return;
    try { await remember(path, threadId, file); }
    finally { await file.close().catch(() => {}); }
  }

  async function current() {
    if (!attachments.size) return [];
    const now = Date.now();
    const [locks, names] = await Promise.all([readWriterLocks(join(home, WRITER_LOCK_DIR), nodeIo), readNames()]);
    const chosen = new Map<string, { at: number; path: string; session: BoardSession }>();
    const retained = new Set<string>();
    for (const [path, attachment] of attachments) {
      const info = await nodeIo.lstat(path).catch(() => undefined);
      if (info?.kind !== 'file' || seen.get(path) !== info.ino) {
        attachments.delete(path); seen.delete(path);
        continue;
      }
      const locked = locks.supported && locks.open.has(attachment.threadId);
      if (now - info.mtimeMs > HISTORY_AVAILABLE_MS && !locked) continue;
      const title = names.get(attachment.threadId);
      const state = await reader.read(path, info, title).catch(() => undefined);
      if (!state?.meta?.attachedThread || state.lastTurnImported) continue;
      retained.add(path);
      const at = lastActivity(state, now) ?? info.mtimeMs;
      const previous = chosen.get(attachment.threadId);
      if (previous && previous.at >= at) continue;
      const session = codexSession({
        threadId: attachment.threadId, state, name: state.nameIsPrompt ? undefined : title, writtenAt: info.mtimeMs, now,
        live: codexLiveness({ lockFolder: locks.supported, locked, cliVersion: state.meta.cliVersion }),
      });
      chosen.set(attachment.threadId, { at, path, session: { ...session, attachedTo: 'codex:' + attachment.parentId } });
    }
    reader.keepOnly(retained);
    return [...chosen.values()];
  }

  return { remember, inspect, current };
}
