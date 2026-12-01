import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Radar, X } from "lucide-react";
import { boardFetch, parseSyncAddress } from "../boardTransport";

export function AndroidConnection({ current, onConnect, onClose }: {
  current: string;
  onConnect: (origin: string) => void;
  onClose?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fieldId = useId();
  const [value, setValue] = useState(current);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      const origin = parseSyncAddress(value);
      let response: Response;
      try { response = await boardFetch("/api/v2/snapshot", {}, origin); }
      catch { throw new Error("连不上看板。请检查 Tailscale 是否已连接，以及同步主机是否在线。"); }
      if (response.status === 403) throw new Error("同步入口拒绝访问。请使用有权限的 Tailscale 账号。");
      const candidate = response.ok ? await response.json().catch(() => null) : null;
      if (!Array.isArray(candidate?.tasks) || !Array.isArray(candidate.tools) || !candidate.summarizer
        || (!Array.isArray(candidate.devices) && candidate.readOnly !== true)) {
        throw new Error("这个地址没有返回看板数据。请从电脑的设备管理复制手机访问地址。");
      }
      onConnect(origin);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "暂时无法连接。");
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="api-dialog sync-device-dialog android-connection"
    aria-labelledby={fieldId + "-title"} onCancel={event => { event.preventDefault(); if (!busy) onClose?.(); }}>
    <header className="api-dialog-head">
      <Radar size={19} aria-hidden="true" /><h2 id={fieldId + "-title"}>连接 lovod-lookout</h2>
      {onClose && <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="关闭连接设置"><X size={17} /></button>}
    </header>
    <form className="sync-device-content" onSubmit={event => void connect(event)}>
      <label htmlFor={fieldId}>同步地址</label>
      <input id={fieldId} type="url" inputMode="url" autoCapitalize="none" spellCheck={false}
        autoComplete="url" placeholder="https://lovod-lookout.…ts.net" value={value} required
        onChange={event => setValue(event.target.value)} disabled={busy} />
      <p>先连接 Tailscale，再粘贴电脑端「设备管理」里的手机访问地址。</p>
      {error && <p role="alert" className="c-failed">{error}</p>}
      <div className="sync-pair-actions"><button className="sync-primary" disabled={busy}>{busy ? "正在连接…" : "连接"}</button></div>
    </form>
  </dialog>;
}
