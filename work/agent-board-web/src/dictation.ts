import { registerPlugin } from "@capacitor/core";
import { ANDROID } from "./boardTransport";

export type DictationStatus = {
  provider: "windows" | "myna" | "android" | "unsupported";
  available: boolean;
  enabled: boolean;
  androidSystem?: boolean;
};

type DesktopDictation = {
  status(): Promise<DictationStatus>;
  setEnabled(enabled: boolean, allowSystem?: boolean): Promise<DictationStatus>;
  start(): Promise<void>;
};

declare global {
  interface Window {
    lookoutDictation?: DesktopDictation;
  }
}

const android = registerPlugin<{
  status(): Promise<DictationStatus>;
  setEnabled(options: { enabled: boolean; allowSystem?: boolean }): Promise<DictationStatus>;
  start(): Promise<{ text: string }>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
}>("LookoutDictation");

export const dictation = ANDROID ? {
  status: () => android.status(),
  setEnabled: (enabled: boolean, allowSystem?: boolean) => android.setEnabled({ enabled, allowSystem }),
  start: () => android.start(),
  stop: () => android.stop(),
  cancel: () => android.cancel(),
} : window.lookoutDictation;

export function dictationError(error: unknown, fallback: string) {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== "string") return fallback;
  const detail = message.slice(message.lastIndexOf("Error: ") + (message.includes("Error: ") ? 7 : 1));
  return /[\u3400-\u9fff]/.test(detail) ? detail : fallback;
}
