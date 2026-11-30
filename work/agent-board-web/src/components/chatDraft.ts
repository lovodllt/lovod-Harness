export const MAX_DRAFT_LENGTH = 8000;
export const MAX_ATTACHMENTS = 3;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const imageTypes: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const textExtensions = /\.(txt|md|csv|tsv|jsonl?|jsx?|tsx?|py|cc|cpp|c|h|hpp|ya?ml|log|sh|html?|css|toml|xml|sql|rs|go|java|ini|diff|patch)$/i;
export const TEXT_FILES = "text/*,.md,.csv,.json,.jsonl,.ts,.tsx,.js,.jsx,.py,.c,.cpp,.h,.hpp,.yml,.yaml,.log,.sh,.toml,.sql,.rs,.go,.diff,.patch";

export type DraftAttachment = { id: string; name: string; size: number } & (
  { kind: "image"; dataUrl: string } | { kind: "text"; text: string }
);

function asDataUrl(file: File, type: string) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("无法读取所选图片。"));
    reader.readAsDataURL(file.slice(0, file.size, type));
  });
}

export async function readDraftAttachment(file: File, allowImages: boolean): Promise<DraftAttachment> {
  const name = (file.name || "剪贴板图片").replace(/[\r\n]/g, " ").slice(0, 120);
  const base = { id: crypto.randomUUID(), name, size: file.size };
  const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
  const imageType = Object.values(imageTypes).includes(file.type) ? file.type : imageTypes[extension];
  if (imageType) {
    if (!allowImages) throw new Error("图片发送需要本机 Codex 服务正在运行。");
    if (!file.size || file.size > MAX_IMAGE_BYTES) throw new Error("请选择小于 8 MiB 的有效图片。");
    try {
      const bitmap = await createImageBitmap(file);
      bitmap.close();
    } catch { throw new Error("浏览器无法打开这张图片。"); }
    return { ...base, kind: "image", dataUrl: await asDataUrl(file, imageType) };
  }
  if (!file.type.startsWith("text/") && !textExtensions.test(name)) throw new Error("请选择图片或文本、代码文件。");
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
