import { useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, Plug, X } from "lucide-react";
import { readSummaryModels, readSummarySettings, saveSummarySettings, testSummarySettings, type SummarySettings, type SummarySettingsForm } from "../api";

const emptyForm: SummarySettingsForm = { enabled: false, baseUrl: "", model: "", apiKey: "" };

export function ApiSettings({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<SummarySettings>();
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState<"save" | "test">();
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [catalog, setCatalog] = useState<{ loading?: boolean; models?: string[]; error?: string }>({});
  const [retry, setRetry] = useState(0);
  const addressManaged = settings?.managed.includes("baseUrl") ?? false;
  const modelManaged = settings?.managed.includes("model") ?? false;
  const canReadModels = !!settings && !modelManaged && /^https?:\/\/[^\s]+$/i.test(form.baseUrl.trim()) && (!!form.apiKey.trim() || settings.hasKey);

  function apply(value: SummarySettings) {
    setSettings(value);
    setForm({ enabled: value.enabled, baseUrl: value.baseUrl, model: value.model, apiKey: "" });
  }

  useEffect(() => {
    const panel = dialog.current;
    if (panel && !panel.open) panel.showModal();
    const controller = new AbortController();
    readSummarySettings(controller.signal).then(apply, () => {
      if (!controller.signal.aborted) setMessage({ ok: false, text: "无法读取本机 API 设置。" });
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!canReadModels) { setCatalog({}); return; }
    const controller = new AbortController();
    setCatalog({ loading: true });
    const timer = window.setTimeout(async () => {
      try {
        const { models, baseUrl } = await readSummaryModels({ baseUrl: form.baseUrl, apiKey: form.apiKey }, controller.signal);
        if (controller.signal.aborted) return;
        setCatalog({ models });
        if ((!addressManaged && baseUrl) || models.length === 1) setForm(current => ({
          ...current, baseUrl: addressManaged ? current.baseUrl : baseUrl ?? current.baseUrl, model: current.model || (models.length === 1 ? models[0] : ""),
        }));
      } catch (error) {
        if (!controller.signal.aborted) setCatalog({ error: error instanceof Error ? error.message : "无法读取模型列表。" });
      }
    }, 600);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [canReadModels, addressManaged, form.baseUrl, form.apiKey, retry]);

  function setField<K extends keyof SummarySettingsForm>(name: K, value: SummarySettingsForm[K]) {
    setForm(old => ({ ...old, [name]: value }));
    setMessage(undefined);
  }

  async function submit(action: "save" | "test") {
    setMessage(undefined);
    setBusy(action);
    try {
      if (action === "save") {
        const saved = await saveSummarySettings(form);
        apply(saved);
        setMessage({ ok: true, text: saved.enabled ? "已保存，AI 摘要将在下一次刷新时启用。" : "已保存，使用规则总结。" });
      } else {
        await testSummarySettings(form);
        setMessage({ ok: true, text: "连接成功，模型已返回回复。" });
      }
    } catch (error) {
      const text = error instanceof Error && error.name !== "TypeError" ? error.message : "无法请求本机服务。";
      setMessage({ ok: false, text });
    } finally {
      setBusy(undefined);
    }
  }

  function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (settings && !busy) void submit("save");
  }

  return (
    <dialog ref={dialog} className="api-dialog" aria-labelledby="api-dialog-title" onClose={onClose}>
      <div className="api-dialog-head">
        <span className="toolmark tm-all" aria-hidden="true"><Plug size={16} /></span>
        <h2 id="api-dialog-title">API 接入</h2>
        <button type="button" className="icon-btn" onClick={() => dialog.current?.close()} aria-label="关闭"><X size={17} /></button>
      </div>
      {!settings && !message && <p className="api-loading">正在读取设置…</p>}
      {settings && (
        <form className="api-form" onSubmit={handleSave}>
          <label className="api-toggle">
            <span><strong>启用 AI 总结</strong><small>用于当前任务和当前进度。关闭时使用规则总结。</small></span>
            <input type="checkbox" checked={form.enabled} disabled={!!busy} onChange={event => setField("enabled", event.target.checked)} />
          </label>
          <label className="api-field">
            <span>接口地址</span>
            <input type="url" value={form.baseUrl} placeholder="https://api.openai.com/v1" maxLength={1024} disabled={!!busy || settings.managed.includes("baseUrl")} onChange={event => setField("baseUrl", event.target.value)} />
          </label>
          <label className="api-field">
            <span>API Key</span>
            <input type="password" autoComplete="off" value={form.apiKey} placeholder={settings.hasKey ? "已配置，留空保留现有密钥" : "输入 API Key"} maxLength={4096} disabled={!!busy || settings.managed.includes("apiKey")} onChange={event => setField("apiKey", event.target.value)} />
          </label>
          <label className="api-field">
            <span>模型</span>
            {catalog.models ? (
              <select value={form.model} disabled={!!busy} onChange={event => setField("model", event.target.value)}>
                <option value="" disabled>选择模型</option>
                {form.model && !catalog.models.includes(form.model) && <option value={form.model}>{form.model}（当前配置）</option>}
                {catalog.models.map(model => <option key={model} value={model}>{model}</option>)}
              </select>
            ) : catalog.error || modelManaged ? (
              <input value={form.model} placeholder="输入模型名称" maxLength={256} disabled={!!busy || modelManaged} onChange={event => setField("model", event.target.value)} />
            ) : (
              <input value={form.model} placeholder={catalog.loading ? "正在读取模型…" : "填好地址与密钥后自动读取"} disabled readOnly />
            )}
          </label>
          {catalog.error && <p className="api-note" role="status">{catalog.error} 可手动填写模型。 <button type="button" className="api-retry" onClick={() => setRetry(n => n + 1)}>重新读取</button></p>}
          {settings.managed.length > 0 && <p className="api-note">灰色字段由环境变量提供。</p>}
          <p className="api-note">启用后，看板会将摘要所需的任务信息发给此接口。连接测试只发送测试文本。</p>
          {message && <p role={message.ok ? "status" : "alert"} className={`api-result${message.ok ? " api-ok" : ""}`}>{message.ok && <CheckCircle2 size={14} />}{message.text}</p>}
          <div className="api-actions">
            <button type="button" disabled={!!busy || !form.baseUrl || !form.model || (!form.apiKey && !settings.hasKey)} onClick={() => void submit("test")}>
              {busy === "test" ? "测试中…" : "测试连接"}
            </button>
            <button type="submit" className="api-primary" disabled={!!busy}>{busy === "save" ? "保存中…" : "保存设置"}</button>
          </div>
        </form>
      )}
      {!settings && message && <p role="alert" className="api-result api-load-failed">{message.text}</p>}
    </dialog>
  );
}
