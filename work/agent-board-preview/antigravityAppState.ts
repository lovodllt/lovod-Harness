import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WAITING_STATUS } from '../agent-lookout/src/collector/adapters/antigravity/app/waits.ts';
import type { Session } from '../agent-lookout/src/core/sessions/session.ts';
import { display, time } from './traceFields.ts';
import type { Activity } from './types.ts';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const idle = 'CASCADE_RUN_STATUS_IDLE';
const running = 'CASCADE_RUN_STATUS_RUNNING';
// Antigravity's persisted Cortex step type for a terminal error message.
const errorMessage = 17;
type AppState = { title?: string; status?: 'idle' | 'working' | 'failed'; at?: number; failure?: string };

function readDatabase<T>(path: string, read: (db: DatabaseSync) => T): T | undefined {
  try {
    if (!lstatSync(path).isFile()) return;
    const db = new DatabaseSync(path, { readOnly: true });
    try { return read(db); } finally { db.close(); }
  } catch { return; }
}

export function antigravityAppStates(home: string, sessions: Session[]) {
  const candidates = sessions.filter(session => session.source === 'antigravity-app');
  const states = new Map<string, AppState>();
  if (!candidates.length) return states;
  return readDatabase(join(home, 'conversation_summaries.db'), db => {
    const summary = db.prepare('SELECT title, status, not_fully_idle, step_count, last_modified_time FROM conversation_summaries WHERE conversation_id = ?');
    for (const session of candidates) {
      const id = session.id.slice('antigravity-app:'.length);
      if (!uuid.test(id)) continue;
      const row = summary.get(id);
      if (!row) continue;
      const state: AppState = { title: usableAntigravityTitle(row.title), at: time(row.last_modified_time) };
      states.set(session.id, state);
      if (session.alive === false || session.status === 'finished') continue;
      if (row.status === running) {
        if (session.status !== 'needs-you') state.status = 'working';
      } else if (row.status === idle && row.not_fully_idle === 0) {
        const latest = readDatabase(join(home, 'conversations', id + '.db'), conversation =>
          conversation.prepare('SELECT idx, step_type, status, substr(step_payload, 1, 4096) AS payload FROM steps ORDER BY idx DESC LIMIT 1').get());
        // A newer step can be visible before the summaries database has caught up.
        if (!latest || typeof row.step_count !== 'number' || latest.idx !== row.step_count - 1 || latest.status === WAITING_STATUS) continue;
        state.status = latest.step_type === errorMessage ? 'failed' : 'idle';
        if (state.status === 'failed') {
          const payload = latest.payload instanceof Uint8Array ? Buffer.from(latest.payload).toString('utf8') : '';
          const detail = /\(code (\d{3})\): ([^\x00-\x1f]{1,220})/.exec(payload);
          state.failure = detail ? display(`HTTP ${detail[1]} · ${detail[2]}`, 220) : 'Antigravity 记录了异常终止。';
        }
      }
    }
    return states;
  }) ?? states;
}

export function usableAntigravityTitle(value: unknown) {
  const title = display(value, 160);
  return title && !uuid.test(title) && !title.includes('\uFFFD') ? title : undefined;
}

export function applyAntigravityAppActivity(activity: Activity, state?: AppState): Activity {
  if (state?.status !== 'failed' || activity.outcome === 'failed') return activity;
  const at = state.at ?? activity.turn?.endedAt ?? activity.turn?.startedAt;
  return {
    ...activity,
    outcome: 'failed',
    failure: state.failure,
    turn: activity.turn && { ...activity.turn, endedAt: at },
    steps: at === undefined ? activity.steps : [
      { id: 'antigravity-app:error:' + at, kind: 'error', title: 'Antigravity 异常终止',
        state: 'failed', at, detail: state.failure },
      ...activity.steps,
    ],
  };
}
