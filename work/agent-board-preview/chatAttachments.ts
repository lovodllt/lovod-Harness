import { display } from './traceFields.ts';
import type { ConversationFile } from './types.ts';

const imageName = /\.(?:jpe?g|png|gif|webp|bmp|heic|svg|avif)$/i;

export function chatFileName(value: unknown, includeImage = false) {
  const name = typeof value === 'string' ? display(value.split(/[/\\]/).at(-1), 120) : undefined;
  return name && (includeImage || !imageName.test(name)) ? name : undefined;
}

export function mentionedChatFiles(raw: string) {
  const declared = /^# Files mentioned by the user:\s*\r?\n([\s\S]*?)^## My request:/m.exec(raw)?.[1];
  if (!declared) return [];
  return [...declared.matchAll(/^## (.+?):\s+([^\r\n]*)$/gm)].flatMap(match => {
    const name = chatFileName(match[1], /[/\\]message-attachments[/\\]/.test(match[2]));
    return name ? [{ name }] : [];
  });
}

export function splitChatAttachments(raw: string): { text: string; files: ConversationFile[] } {
  // Text files sent by the board are encoded as fenced sections at the end of the message.
  const sections = /(^|\n\n)附件 ([^\r\n]{1,120})\n\n(`{3,})\n([\s\S]*?)\n\3(?=$|\n\n附件 [^\r\n]{1,120}\n\n`{3,}\n)/g;
  let files: ConversationFile[] = [];
  let start = -1;
  let end = -1;
  for (const match of raw.matchAll(sections)) {
    const file = chatFileName(match[2]);
    if (!file) continue;
    if (match.index !== end) { start = match.index; files = []; }
    end = match.index + match[0].length;
    files.push({ name: file, text: match[4] });
  }
  return start >= 0 && end === raw.length
    ? { text: raw.slice(0, start).trimEnd(), files }
    : { text: raw, files: [] };
}
