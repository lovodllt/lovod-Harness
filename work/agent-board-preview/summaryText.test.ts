import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { rulesHeadline } from './activities.ts';
import { summarySentence, summaryText } from './summaryText.ts';
import { createSummarizer } from './summarizer.ts';
import { rulesStage } from './taskStage.ts';
import { newStats, type Activity, type Task } from './types.ts';

const identifiers = '末权分别为 12ab34ef…、5e6f78a9…，';
const message = `两轮训练已经完成（${identifiers}）。`;
const evidence: Activity = {
  depth: 'full', stats: newStats(), truncated: false, steps: [], outcome: 'done',
  lastMessage: { text: message, at: 42 },
};

test('summary strips a labeled list of weight fingerprints and its empty parentheses', () => {
  assert.equal(summaryText(message, 100), '两轮训练已经完成。');
  assert.equal(summaryText('训练已完成，' + identifiers + '开始测试 OSD。', 100), '训练已完成，开始测试 OSD。');
  assert.equal(summaryText('12ab34ef… 和 5e6f78a9…', 100), undefined);
  assert.equal(summaryText('已完成 38 组，恢复 7 对，AP50 0.82，使用 model_12ab34ef.pt。', 100),
    '已完成 38 组，恢复 7 对，AP50 0.82，使用 model_12ab34ef.pt。');
  assert.equal(summarySentence('有。' + message), '两轮训练已经完成。');
  assert.equal(summaryText('已经完成两个项目的测试数据整理和复核，后续需要补齐额外的交接材料。', 24), '已经完成两个项目的测试数据整理和复核');
});

test('rules preserve the meaningful result in the task list and stage', () => {
  assert.equal(rulesHeadline('idle', evidence), '已完成：两轮训练已经完成。');
  assert.equal(rulesStage('idle', evidence)?.progress, '两轮训练已经完成。');
  assert.match(evidence.lastMessage!.text, /12ab34ef/);
});

test('AI summary input and output filter opaque identifiers while retaining results', async () => {
  const llm = createSummarizer({ baseUrl: 'http://localhost:1/v1', apiKey: 'mock', model: 'mock' }, async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    assert.doesNotMatch(body.messages[1].content, /12ab34ef|5e6f78a9|末权/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ headline: message, currentProgress: message }) } }] });
  });
  const task: Task = {
    id: 'codex:fixture', tool: 'codex', surface: 'CLI', title: '训练', status: 'idle',
    headline: '训练已完成', headlineSource: 'rules', updatedAt: 42, depth: 'full', stats: newStats(),
    stage: rulesStage('idle', evidence), lastMessage: evidence.lastMessage,
  };
  const activity = { ...evidence, steps: [{ id: 'step', kind: 'message' as const, title: message, at: 42, state: 'done' as const }] };
  llm.decorate(task, activity);
  await delay(0);
  const ai = llm.decorate(task, activity);
  assert.equal(ai.headlineSource, 'llm');
  assert.equal(ai.headline, '两轮训练已经完成。');
  assert.equal(ai.stage?.progress, '两轮训练已经完成。');
});
