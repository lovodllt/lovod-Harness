import { DOCUMENT_FILES, IMAGE_FILES, isTextAttachment, MAX_ATTACHMENT_BYTES, TEXT_FILES, uploadFileName } from "../../../agent-board-preview/attachmentPolicy";

export const MAX_DRAFT_LENGTH = 8000;
export { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES } from "../../../agent-board-preview/attachmentPolicy";
const imageTypes: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
export const attachmentAccept = (images: boolean, files: boolean) => [
  TEXT_FILES, files && DOCUMENT_FILES, (images || files) && IMAGE_FILES,
].filter(Boolean).join(",");

export type DraftAttachment = { id: string; name: string; size: number } & (
  { kind: "image"; dataUrl: string } | { kind: "text"; text: string } | { kind: "file"; data: string }
);

function asDataUrl(file: File, type: string) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("无法读取所选附件。"));
    reader.readAsDataURL(file.slice(0, file.size, type));
  });
}

export async function readDraftAttachment(file: File, allowImages: boolean, allowFiles: boolean): Promise<DraftAttachment> {
  const name = (file.name || "剪贴板图片").replace(/[\r\n]/g, " ").slice(0, 120);
  const base = { id: crypto.randomUUID(), name, size: file.size };
  const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
  const imageType = Object.values(imageTypes).includes(file.type) ? file.type : imageTypes[extension];
  if (imageType && allowImages) {
    if (!file.size || file.size > MAX_ATTACHMENT_BYTES) throw new Error("请选择不超过 8 MiB 的有效图片。");
    try {
      const bitmap = await createImageBitmap(file);
      bitmap.close();
    } catch { throw new Error("浏览器无法打开这张图片。"); }
    return { ...base, kind: "image", dataUrl: await asDataUrl(file, imageType) };
  }
  const uploadName = uploadFileName(file.name);
  if (allowFiles && uploadName) {
    if (!file.size || file.size > MAX_ATTACHMENT_BYTES) throw new Error("请选择不超过 8 MiB 的非空附件。");
    const url = await asDataUrl(file, "application/octet-stream");
    return { ...base, name: uploadName, kind: "file", data: url.slice(url.indexOf(",") + 1) };
  }
  if (imageType) throw new Error("当前会话无法发送图片。");
  if (!file.type.startsWith("text/") && !isTextAttachment(name)) throw new Error(
    allowFiles ? "请选择支持的图片、文档或文本文件。" : "当前会话支持 UTF-8 文本附件。");
  if (file.size > MAX_DRAFT_LENGTH * 4) throw new Error("此文本文件超过单条消息长度限制。");
  const text = await file.text();
  if (!text.trim() || text.includes("\0") || text.includes("\uFFFD")) throw new Error("请选择 UTF-8 编码的文本文件。");
  if (text.length > MAX_DRAFT_LENGTH) throw new Error("此文本文件超过单条消息长度限制。");
  return { ...base, kind: "text", text };
}

export function draftMessage(text: string, attachments: DraftAttachment[]) {
  const sections = [text.trim()];
  for (const file of attachments) {
    if (file.kind !== "text") continue;
    const fence = String.fromCharCode(96).repeat(Math.max(3, ...(file.text.match(/`+/g) ?? []).map(run => run.length + 1)));
    sections.push(`附件 ${file.name}\n\n${fence}\n${file.text}${file.text.endsWith("\n") ? "" : "\n"}${fence}`);
  }
  return sections.filter(Boolean).join("\n\n");
}
