import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_TIMELINE_BYTES, limitTimeline, MIN_TIMELINE_BYTES, parseTimelineBytes } from './timelineBudget.ts';
import type { Step } from './types.ts';

const step = (id: string, output?: string): Step => ({ id, at: 1, title: '运行测试', kind: 'command', state: 'done', output });

test('the byte budget includes UTF-8 output and retains the newest contiguous records', () => {
  const entries = [step('latest', '测试输出\n'.repeat(15)), step('older', '你好'.repeat(15)), step('oldest')];
  const exact = Buffer.byteLength(JSON.stringify(entries.slice(0, 2)));
  assert.deepEqual(limitTimeline(entries, exact), { steps: entries.slice(0, 2), limitedByLength: true });
  assert.deepEqual(limitTimeline(entries, exact - 1), { steps: entries.slice(0, 1), limitedByLength: true });
});

test('short records can exceed the old item count, and large entries retain the latest summary', () => {
  const entries = Array.from({ length: 750 }, (_, i) => step(String(i)));
  assert.deepEqual(limitTimeline(entries, DEFAULT_TIMELINE_BYTES), { steps: entries, limitedByLength: false });
  const oversized = step('latest', '输'.repeat(MIN_TIMELINE_BYTES));
  const limited = limitTimeline([oversized, step('old')], MIN_TIMELINE_BYTES);
  assert.equal(limited.steps[0]?.id, 'latest');
  assert.equal(limited.steps[0]?.output, undefined);
  assert.equal(limited.limitedByLength, true);
  assert.ok(Buffer.byteLength(JSON.stringify(limited.steps)) <= MIN_TIMELINE_BYTES);
});

test('timeline byte requests are bounded and use the default when unspecified', () => {
  assert.equal(parseTimelineBytes(null), DEFAULT_TIMELINE_BYTES);
  assert.equal(parseTimelineBytes('16384'), MIN_TIMELINE_BYTES);
  for (const invalid of ['', '-8', '100', '1e8', '9999999']) assert.equal(parseTimelineBytes(invalid), undefined);
});
