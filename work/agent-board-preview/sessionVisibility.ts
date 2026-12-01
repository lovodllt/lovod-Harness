import type { Session } from '../agent-lookout/src/core/sessions/session.ts';
import type { TaskStatus } from './types.ts';

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

export function visibleSession(status: TaskStatus, at: number, now: number): boolean {
  return status === 'working' || status === 'needs-you' || at <= 0 || now - at <= FIVE_HOURS_MS;
}

export function sessionShowsToolInUse(session: Pick<Session, 'alive' | 'status' | 'lastWriteAt' | 'statusSince' | 'startedAt'>, now: number): boolean {
  if (session.alive === true) return true;
  if (session.alive === false || (session.status !== 'working' && session.status !== 'needs-you')) return false;
  const at = session.lastWriteAt ?? session.statusSince ?? session.startedAt;
  return at !== null && at > 0 && now - at <= FIVE_HOURS_MS;
}
