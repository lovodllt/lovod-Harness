import { useEffect, useRef, useState } from "react";
import { demoSnapshot, demoTimeline } from "./mock";
import type { Snapshot, Timeline } from "./types";

export const DEMO = new URLSearchParams(location.search).has("demo");
const POLL_MS = 3000;
const SUMMARIZER_SETTINGS = "/api/v2/settings/summarizer";

export type SummarySettings = {
  enabled: boolean;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  managed: ("baseUrl" | "apiKey" | "model")[];
};
export type SummarySettingsForm = Pick<SummarySettings, "enabled" | "baseUrl" | "model"> & { apiKey: string };

async function postSettings<T>(path: string, form: SummarySettingsForm, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(12000);
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Board-Settings": "1" },
    body: JSON.stringify(form),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "请求失败。");
  return payload as T;
}

export const readSummarySettings = (signal?: AbortSignal) => getJson<SummarySettings>(SUMMARIZER_SETTINGS, signal);
export const saveSummarySettings = (form: SummarySettingsForm) => postSettings<SummarySettings>(SUMMARIZER_SETTINGS, form);
export const testSummarySettings = (form: SummarySettingsForm) => postSettings<{ ok: true; model: string }>(SUMMARIZER_SETTINGS + "/test", form);
export const readSummaryModels = (connection: Pick<SummarySettingsForm, "baseUrl" | "apiKey">, signal: AbortSignal) =>
  postSettings<{ models: string[]; baseUrl?: string }>(SUMMARIZER_SETTINGS + "/models", { ...connection, enabled: false, model: "" }, signal);

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(url, { signal, cache: "no-store" });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return (await r.json()) as T;
}

export type Live<T> = { data?: T; error?: string; loading: boolean; at?: number };

function usePoll<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>): Live<T> {
  const [state, setState] = useState<Live<T>>({ loading: true });
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (key == null) { setState({ loading: false }); return; }
    let stop = false;
    let timer: number | undefined;
    let ctrl: AbortController | undefined;
    setState((s) => ({ ...s, loading: true, data: undefined }));
    const tick = async () => {
      ctrl = new AbortController();
      try {
        const data = await loadRef.current(ctrl.signal);
        if (!stop) setState({ data, loading: false, at: Date.now() });
      } catch (e) {
        if (!stop && !(e instanceof DOMException && e.name === "AbortError")) {
          setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) }));
        }
      }
      if (!stop) timer = window.setTimeout(tick, document.hidden ? POLL_MS * 4 : POLL_MS);
    };
    tick();
    return () => { stop = true; ctrl?.abort(); window.clearTimeout(timer); };
  }, [key]);
  return state;
}

export function useSnapshot(): Live<Snapshot> {
  return usePoll("snapshot", (signal) =>
    DEMO ? Promise.resolve(demoSnapshot()) : getJson<Snapshot>("/api/v2/snapshot", signal));
}

export function useTimeline(id: string | null): Live<Timeline> {
  return usePoll(id, (signal) =>
    DEMO || id!.includes(":demo-")
      ? Promise.resolve(demoTimeline(id!))
      : getJson<Timeline>(`/api/v2/tasks/${encodeURIComponent(id!)}/timeline?limit=200`, signal));
}
