import { createHash } from 'node:crypto';
import { display, obj } from './traceFields.ts';

const tool = 'request_user_input_async';
const open = '<send_user_message_question_reply>';
const close = '</send_user_message_question_reply>';

export type AsyncPrompt = {
  id: string;
  turnId?: string;
  questions: { id: string; text: string; options: { label: string; value: string }[]; other: true; secret: false }[];
};

export function readAsyncPrompt(callId: string, turnId: string | undefined, input: unknown): AsyncPrompt | undefined {
  if (!Array.isArray(input) || !input.length || input.length > 3) return;
  const questions: AsyncPrompt['questions'] = [];
  for (const [index, raw] of input.entries()) {
    const question = obj(raw);
    const text = display(question.title, 512, true);
    if (!text) return;
    const options = Array.isArray(question.options) ? question.options.flatMap(value => {
      const label = display(value, 512, true);
      return label && typeof value === 'string' ? [{ label, value }] : [];
    }) : [];
    questions.push({ id: JSON.stringify([tool, callId, index]), text, options, other: true, secret: false });
  }
  return { id: 'async:' + callId, turnId, questions };
}

export function readAsyncReplies(text: string) {
  const body = text.trim();
  if (!body.startsWith(open) || !body.endsWith(close)) return [];
  try {
    const parsed = JSON.parse(body.slice(open.length, -close.length));
    return (Array.isArray(parsed) ? parsed : [parsed]).flatMap(raw => {
      const { questionItemId, question, answer } = obj(raw);
      if (typeof questionItemId !== 'string' || typeof question !== 'string' || typeof answer !== 'string') return [];
      let key: unknown;
      try { key = JSON.parse(questionItemId); } catch { return []; }
      if (!Array.isArray(key) || key.length !== 3 || key[0] !== tool || typeof key[1] !== 'string' || !Number.isInteger(key[2])) return [];
      return [{ id: questionItemId, callId: key[1], question, answer }];
    });
  } catch { return []; }
}

export function asyncReplyText(replies: ReturnType<typeof readAsyncReplies>) {
  return replies.map(reply => `${reply.question}\n${reply.answer}`).join('\n\n');
}

export function encodeAsyncAnswer(prompt: AsyncPrompt, input: unknown) {
  const choices = obj(input);
  const replies = [];
  for (const question of prompt.questions) {
    const choice = obj(Object.hasOwn(choices, question.id) ? choices[question.id] : undefined);
    const answer = Number.isInteger(choice.option) ? question.options[choice.option]?.value
      : typeof choice.text === 'string' ? choice.text.trim() : undefined;
    if (!answer || answer.length > 2000 || answer.includes('\0')) return;
    const title = Buffer.from(question.text).subarray(0, 512).toString('utf8').replace(/\uFFFD$/, '').replace(/[\r\n]/g, ' ');
    replies.push({ questionItemId: question.id, question: title, answer });
  }
  return open + '\n' + JSON.stringify(replies) + '\n' + close;
}

export function asyncAnswerId(taskId: string, promptId: string) {
  const body = createHash('sha256').update(JSON.stringify([taskId, promptId])).digest('hex').slice(0, 32);
  return `${body.slice(0, 8)}-${body.slice(8, 12)}-${body.slice(12, 16)}-${body.slice(16, 20)}-${body.slice(20)}`;
}
