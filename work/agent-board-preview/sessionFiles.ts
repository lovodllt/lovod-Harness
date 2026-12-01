import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { MAX_ATTACHMENT_BYTES, uploadFileName } from './attachmentPolicy.ts';

export type SessionFile = { name: string; data: Buffer };

export function readSessionFile(raw: unknown) {
  const { name: rawName, data } = (raw ?? {}) as { name?: unknown; data?: unknown };
  const name = uploadFileName(rawName);
  if (!name || typeof data !== 'string' || !data.length || data.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4
    || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return;
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.toString('base64') !== data) return;
  return { name, data: bytes };
}

export function fileIntent(text: string, files: SessionFile[]) {
  return files.length ? JSON.stringify([text, files.map(file => [file.name, createHash('sha256').update(file.data).digest('hex')])]) : text;
}

export async function withSessionFiles(dbPath: string, requestId: string, text: string, files: SessionFile[]) {
  if (!files.length) return text;
  const root = resolve(dirname(dbPath), 'message-attachments', requestId);
  const declarations = await Promise.all(files.map(async ({ name, data }, index) => {
    const directory = join(root, String(index + 1));
    const path = join(directory, name);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(path, data, { flag: 'wx', mode: 0o600 });
    return `## ${name}: ${path}`;
  }));
  return `# Files mentioned by the user:\n\n${declarations.join('\n')}\n\n## My request:\n\n${text}`;
}
