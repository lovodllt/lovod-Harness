export type UserMessageLimit = number | "all";
export type SessionPreferences = { historyDays: number; userMessageLimit: UserMessageLimit; timelineKiB: number };

export const MAX_HISTORY_DAYS = 30;
export const CONVERSATION_PAGE_USERS = 20;
export const MIN_TIMELINE_KIB = 16;
export const MAX_TIMELINE_KIB = 2048;
export const BYTES_PER_KIB = 1024;
export const DEFAULT_SESSION_PREFERENCES: SessionPreferences = { historyDays: 1, userMessageLimit: 5, timelineKiB: 256 };
const STORAGE_KEY = "lookout-session-preferences";
const DAY_MS = 86_400_000;

export function validHistoryDays(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 1 && Number(value) <= MAX_HISTORY_DAYS;
}

export function validUserMessageLimit(value: unknown): value is UserMessageLimit {
  return value === "all" || Number.isSafeInteger(value) && Number(value) >= 1;
}

export function validTimelineLength(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= MIN_TIMELINE_KIB && Number(value) <= MAX_TIMELINE_KIB;
}

export function readSessionPreferences(): SessionPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<SessionPreferences> | null;
    return {
      historyDays: validHistoryDays(saved?.historyDays) ? saved.historyDays : DEFAULT_SESSION_PREFERENCES.historyDays,
      userMessageLimit: validUserMessageLimit(saved?.userMessageLimit) ? saved.userMessageLimit : DEFAULT_SESSION_PREFERENCES.userMessageLimit,
      timelineKiB: validTimelineLength(saved?.timelineKiB) ? saved.timelineKiB : DEFAULT_SESSION_PREFERENCES.timelineKiB,
    };
  } catch { return DEFAULT_SESSION_PREFERENCES; }
}

export function saveSessionPreferences(value: SessionPreferences) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
}

export function sessionIsVisible(task: { status: string; statusSince?: number; updatedAt: number }, now: number, days: number) {
  if (task.status === "working" || task.status === "needs-you") return true;
  const at = task.status === "idle" ? task.statusSince ?? task.updatedAt : task.updatedAt;
  return at <= 0 || now - at <= days * DAY_MS;
}
