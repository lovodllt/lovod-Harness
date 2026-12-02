import type { Session } from '../agent-lookout/src/core/sessions/session.ts';
import type { BoardSession, TaskStatus } from './types.ts';

export const DAY_MS = 86_400_000;
export const HISTORY_AVAILABLE_MS = 30 * DAY_MS;

export function visibleSession(status: TaskStatus, at: number, now: number, historyMs = DAY_MS): boolean {
  return status === 'working' || status === 'needs-you' || at <= 0 || now - at <= historyMs;
}

export function sessionUpdatedAt(session: Pick<Session, 'lastWriteAt' | 'statusSince' | 'startedAt'>) {
  return Math.floor(Math.max(session.lastWriteAt ?? 0, session.statusSince ?? 0, session.startedAt ?? 0));
}

type DetailCandidate = Pick<BoardSession, 'id' | 'attachedTo' | 'status' | 'lastWriteAt' | 'statusSince' | 'startedAt'>;

export function detailSessionIds(sessions: readonly DetailCandidate[], now: number, recentLimit: number) {
  const recent = sessions.filter(session => visibleSession(session.status, sessionUpdatedAt(session), now));
  const detailIds = new Set(recent.slice(0, recentLimit).map(session => session.id));
  const byId = new Map(sessions.map(session => [session.id, session]));
  // The frontend can display older ancestors as context for any recent branch.
  for (const session of recent) {
    let parentId = session.attachedTo;
    while (parentId && !detailIds.has(parentId)) {
      const parent = byId.get(parentId);
      if (!parent) break;
      detailIds.add(parentId);
      parentId = parent.attachedTo;
    }
  }
  return detailIds;
}

export function sessionShowsToolInUse(session: Pick<Session, 'alive' | 'status' | 'lastWriteAt' | 'statusSince' | 'startedAt'>, now: number): boolean {
  if (session.alive === true) return true;
  if (session.alive === false || (session.status !== 'working' && session.status !== 'needs-you')) return false;
  const at = sessionUpdatedAt(session);
  return at > 0 && now - at <= DAY_MS;
}
