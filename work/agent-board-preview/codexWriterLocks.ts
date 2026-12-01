import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { threadIdOfLock } from '../agent-lookout/src/collector/adapters/codex/writerLocks.ts';
import type { Session } from '../agent-lookout/src/core/sessions/session.ts';

export function activeLinuxLocks(text: string): Set<string> {
  const locks = new Set<string>();
  for (const line of text.split('\n')) {
    const match = /^\s*\d+:\s+\S+\s+\S+\s+\S+\s+-?\d+\s+([\da-f]+):([\da-f]+):(\d+)\s/i.exec(line);
    if (!match) continue;
    const major = BigInt('0x' + match[1]);
    const minor = BigInt('0x' + match[2]);
    // Linux dev_t puts the higher major and minor bits outside the low 20 bits.
    const device = (minor & 0xffn) | ((major & 0xfffn) << 8n) | ((minor >> 8n) << 20n) | ((major >> 12n) << 44n);
    locks.add(`${device}:${match[3]}`);
  }
  return locks;
}

export async function settleCodexWriterLocks(sessions: Session[], directory: string): Promise<Session[]> {
  if (process.platform !== 'linux') return sessions;
  const files = await Promise.all(sessions.map(async session => {
    if (session.source !== 'codex' || session.surface !== 'terminal' || session.status !== 'working' || session.alive === true) return;
    const name = session.id.slice('codex:'.length) + '.lock';
    if (!threadIdOfLock(name)) return;
    const info = await lstat(join(directory, name), { bigint: true }).catch(() => undefined);
    if (info?.isFile()) return `${info.dev}:${info.ino}`;
  }));
  if (!files.some(Boolean)) return sessions;
  // Read the kernel's lock table without opening or taking any of Codex's locks.
  const table = await readFile('/proc/locks', 'utf8').catch(() => undefined);
  if (table === undefined) return sessions;
  const held = activeLinuxLocks(table);
  if (table.trim() && !held.size) return sessions;
  return sessions.map<Session>((session, index) => {
    const file = files[index];
    if (!file || held.has(file)) return session;
    return { ...session, status: 'finished', alive: false, statusSince: session.lastWriteAt ?? session.statusSince };
  });
}
