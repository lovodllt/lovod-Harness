import type { Session } from '../agent-lookout/src/core/sessions/session.ts';
import type { TaskStatus } from './types.ts';

export const DAY_MS = 86_400_000;
export const HISTORY_AVAILABLE_MS = 30 * DAY_MS;

export function visibleSession(status: TaskStatus, at: number, now: number, historyMs = DAY_MS): boolean {
  return status === 'working' || status === 'needs-you' || at <= 0 || now - at <= historyMs;
}

export function sessionUpdatedAt(session: Pick<Session, 'lastWriteAt' | 'statusSince' | 'startedAt'>) {
  return Math.floor(Math.max(session.lastWriteAt ?? 0, session.statusSince ?? 0, session.startedAt ?? 0));
}

export function sessionShowsToolInUse(session: Pick<Session, 'alive' | 'status' | 'lastWriteAt' | 'statusSince' | 'startedAt'>, now: number): boolean {
  if (session.alive === true) return true;
  if (session.alive === false || (session.status !== 'working' && session.status !== 'needs-you')) return false;
  const at = sessionUpdatedAt(session);
  return at > 0 && now - at <= DAY_MS;
}
