import type { TaskStatus } from './types.ts';

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

export function visibleSession(status: TaskStatus, at: number, now: number): boolean {
  return status === 'working' || status === 'needs-you' || at <= 0 || now - at <= FIVE_HOURS_MS;
}
