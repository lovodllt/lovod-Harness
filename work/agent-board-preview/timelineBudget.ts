import type { Step } from './types.ts';

export const DEFAULT_TIMELINE_BYTES = 256 * 1024;
export const MIN_TIMELINE_BYTES = 16 * 1024;
export const MAX_TIMELINE_BYTES = 2048 * 1024;

export function parseTimelineBytes(raw: string | null): number | undefined {
  if (raw === null) return DEFAULT_TIMELINE_BYTES;
  if (!/^\d{1,7}$/.test(raw)) return;
  const bytes = Number(raw);
  if (bytes >= MIN_TIMELINE_BYTES && bytes <= MAX_TIMELINE_BYTES) return bytes;
}

/** The newest contiguous prefix whose JSON array fits in the UTF-8 budget. */
export function limitTimeline(steps: Step[], maxBytes: number) {
  const kept: Step[] = [];
  let bytes = 2; // Opening and closing brackets.
  for (const step of steps) {
    const size = Buffer.byteLength(JSON.stringify(step), 'utf8') + (kept.length ? 1 : 0);
    if (bytes + size <= maxBytes) {
      kept.push(step);
      bytes += size;
      continue;
    }
    if (!kept.length) {
      // Keep the newest action visible when a single entry's contents exceed the entire budget.
      const { id, kind, at, state, turnId, title, detail, durationMs, exitCode } = step;
      const summary: Step = { id, kind, at, state, turnId, title, detail, durationMs, exitCode };
      if (bytes + Buffer.byteLength(JSON.stringify(summary), 'utf8') <= maxBytes) kept.push(summary);
    }
    return { steps: kept, limitedByLength: true };
  }
  return { steps: kept, limitedByLength: false };
}
