import { display } from './traceFields.ts';

export const SUMMARY_TASK_LENGTH = 50;
export const SUMMARY_PROGRESS_LENGTH = 100;

// Match identifiers only as standalone values, so measurements and filenames survive.
const checksum = '(?=[a-f0-9]*[a-f])(?=[a-f0-9]*[0-9])[a-f0-9]{7,64}';
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const value = String.raw`(?:${uuid}|${checksum})(?![\w/-]|\.[a-z0-9])(?:…+|\.{3})?`;
const quotes = "[\"'`“”‘’]?";
const atom = `${quotes}${value}${quotes}`;
const group = String.raw`${atom}(?:\s*(?:[、，,]|和|及|与|以及)\s*${atom})*`;
const label = '(?:末权|末轮权重|末次权重|末次检查点|最后(?:一轮)?权重|最终权重|最佳权重|检查点|权重哈希|权重指纹|提交哈希|(?:SHA(?:-?(?:1|256))?|MD5|checksum|hash|校验和|哈希|指纹))';
const labeledList = new RegExp(String.raw`${label}\s*(?:(?:的)?(?:SHA(?:-?(?:1|256))?|MD5|哈希|指纹)\s*)?(?:分别\s*)?(?:为|是|[=:：])?\s*${group}`, 'ig');
const standaloneList = new RegExp(String.raw`(?<![\w/.-])${group}`, 'ig');
const emptyPairs = /（[\s，、；,;：:·]*）|\([\s，、；,;：:·]*\)|\[[\s，、；,;：:·]*\]/g;

export function summaryText(input: unknown, limit: number, multiline = false): string | undefined {
  if (typeof input !== 'string') return;
  const concise = input
    .replace(labeledList, '')
    .replace(standaloneList, '')
    .replace(emptyPairs, '')
    .replace(/[，、；,;][ \t]*(?:[，、；,;][ \t]*)+/g, '，')
    .replace(/[，、；,;：:·]+[ \t]*(?=[。！？!?]|$)/gm, '')
    .replace(/(?<=\n|^)[ \t，、；,;：:·]+/gm, '')
    .replace(/\s+([。！？!?，、])/g, '$1')
    .trim();
  return /[\p{L}\p{N}]/u.test(concise) ? display(concise, limit, multiline) : undefined;
}

export function summarySentence(input: unknown, limit = SUMMARY_PROGRESS_LENGTH): string | undefined {
  const text = summaryText(input, 800, true)?.replace(/\*\*|`/g, '');
  const parts = text?.split(/\n|(?<=[。！？!?])\s*|(?<=\.)\s+/u).map(line => line.trim()).filter(Boolean) ?? [];
  return summaryText(parts.find(part => !/^(?:有|是|对|好|可以|收到|是的|好的)[。！!]?$/u.test(part)), limit);
}
