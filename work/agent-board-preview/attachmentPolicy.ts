export const MAX_ATTACHMENTS = 3;
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

const textExtensions = 'txt md markdown csv tsv json jsonl js jsx ts tsx py c cc cpp h hpp cs yaml yml log sh ps1 html htm css toml xml sql rs go java ini diff patch tex rtf'.split(' ');
const documentExtensions = 'pdf doc docx odt xls xlsx ods ppt pptx odp pages numbers key epub ipynb svg bmp tif tiff heic heif avif'.split(' ');
const imageExtensions = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
const extensions = new Set([...textExtensions, ...documentExtensions, ...imageExtensions]);

export const TEXT_FILES = ['text/*', ...textExtensions.map(ext => '.' + ext)].join(',');
export const DOCUMENT_FILES = documentExtensions.map(ext => '.' + ext).join(',');
export const IMAGE_FILES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', ...imageExtensions.map(ext => '.' + ext)].join(',');
export const isTextAttachment = (name: string) => textExtensions.includes(name.split('.').at(-1)?.toLowerCase() ?? '');

export function uploadFileName(value: unknown) {
  if (typeof value !== 'string') return;
  const name = value.trim();
  if (!name || name.length > 120 || /[<>:"/\\|?*\x00-\x1f\x7f]/.test(name)
    || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*\./i.test(name)) return;
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || !extensions.has(name.slice(dot + 1).toLowerCase())) return;
  return name;
}
