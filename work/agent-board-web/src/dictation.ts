export type DictationStatus = {
  provider: "windows" | "myna" | "local" | "unsupported";
  available: boolean;
  enabled: boolean;
};

type DesktopDictation = {
  status(): Promise<DictationStatus>;
  setEnabled(enabled: boolean): Promise<DictationStatus>;
  start(provider: DictationStatus["provider"]): Promise<{ recording?: boolean; text?: string } | undefined>;
  cancel(): Promise<void>;
};

declare global {
  interface Window {
    lookoutDictation?: DesktopDictation;
  }
}

export const dictation = window.lookoutDictation;

export function dictationError(error: unknown, fallback: string) {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== "string") return fallback;
  const detail = message.slice(message.lastIndexOf("Error: ") + (message.includes("Error: ") ? 7 : 1));
  return /[\u3400-\u9fff]/.test(detail) ? detail : fallback;
}
