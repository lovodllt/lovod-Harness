import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUp } from "lucide-react";
import { MessageRequestError, readSessionLaunchOptions, readSessionLaunchReceipt, startSession } from "../api";
import { TOOL_META } from "../format";
import type { SessionLaunchOptions, SessionLaunchReceipt, SyncDevice, ToolId } from "../types";
import { ChatSelect, ChatWindow, ModelControls } from "./ChatWindow";

type Attempt = { device: string; requestId: string; text: string; model?: string; effort?: string };

export function NewSession({ tool, devices, preferredDevice, onClose, onStarted }: {
  tool: ToolId; devices: SyncDevice[]; preferredDevice: string; onClose: () => void; onStarted: (taskId: string) => void;
}) {
  const [device, setDevice] = useState(preferredDevice);
  const [options, setOptions] = useState<SessionLaunchOptions>();
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [draft, setDraft] = useState("");
  const [attempt, setAttempt] = useState<Attempt>();
  const [receipt, setReceipt] = useState<SessionLaunchReceipt>();
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const composing = useRef(false);
  const target = devices.find(item => item.id === device);
  const canStart = !!target && !!options && !attempt && !posting && !!draft.trim();

  useEffect(() => {
    if (!device) return;
    const controller = new AbortController();
    setOptions(undefined);
    setModel("");
    setEffort("");
    setError("");
    void readSessionLaunchOptions(device, tool, controller.signal).then(data => {
      if (!controller.signal.aborted) setOptions(data);
    }).catch(() => {
      if (!controller.signal.aborted) setError("未能读取这台电脑的启动选项。");
    });
    return () => controller.abort();
  }, [device, tool]);

  useEffect(() => {
    if (!receipt) return;
    if (receipt.state === "started" && receipt.taskId) onStarted(receipt.taskId);
    if (receipt.state === "rejected") {
      setError(receipt.detail ?? "新建失败，草稿已保留。");
      if (!receipt.taskId) setAttempt(undefined);
    }
    if (receipt.state === "unconfirmed") setError(receipt.detail ?? "未能确认首条消息是否已送达，请查看原工具。");
  }, [receipt, onStarted]);

  useEffect(() => {
    if (!attempt || posting || (receipt && receipt.state !== "starting")) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function check() {
      if (!attempt || controller.signal.aborted) return;
      try {
        const result = await readSessionLaunchReceipt(attempt.device, tool, attempt.requestId, controller.signal);
        if (controller.signal.aborted) return;
        setReceipt(result);
        if (result.state !== "starting") return;
        setError("");
      } catch {
        if (!controller.signal.aborted) setError("暂未收到回执，可以重试同一请求。");
      }
      if (!controller.signal.aborted) timer = window.setTimeout(check, 1500);
    }
    timer = window.setTimeout(check, 1000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [attempt, posting, receipt?.state, tool]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || (attempt ? !error || !!receipt : !canStart)) return;
    const outgoing = attempt ?? { device, requestId: crypto.randomUUID(), text: draft.trim(), model: model || undefined, effort: effort || undefined };
    const { device: onDevice, ...body } = outgoing;
    busy.current = true;
    setAttempt(outgoing);
    setReceipt(undefined);
    setPosting(true);
    setError("");
    try {
      setReceipt(await startSession(onDevice, tool, body));
    } catch (err) {
      if (err instanceof MessageRequestError) setAttempt(undefined);
      setError(err instanceof Error ? err.message : "无法新建会话。");
    } finally {
      busy.current = false;
      setPosting(false);
    }
  }

  return <ChatWindow open tool={tool} title={`新建 ${TOOL_META[tool].name} 会话`} onClose={onClose}
    meta={options?.cwd && <span title={options.cwd}>{options.cwd}</span>}>
    <div className="chat-history">
      {attempt && !error && <p className="chat-empty" role="status">正在创建会话并发送首条消息…</p>}
    </div>
    <form className="chat-composer" onSubmit={event => void submit(event)}>
      <div className="chat-composer-box">
        <div className="chat-config">
          <ChatSelect label="电脑" value={device} disabled={!!attempt || !devices.length} onChange={setDevice}>
            {!target && <option value={device}>{devices.length ? "请选择电脑" : "没有可用电脑"}</option>}
            {devices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </ChatSelect>
          <ModelControls defaults models={options?.models ?? []} defaultEfforts={options?.defaultEfforts}
            model={model} effort={effort} disabled={!options || !!attempt}
            onModel={value => {
              setModel(value);
              const efforts = value ? options?.models.find(item => item.id === value)?.efforts : options?.defaultEfforts;
              if (!efforts?.includes(effort)) setEffort("");
            }} onEffort={setEffort} />
        </div>
        <textarea aria-label="首条消息" placeholder="输入首条消息…" value={draft} maxLength={8000} rows={2}
          onChange={event => setDraft(event.target.value)} readOnly={!!attempt}
          onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
          onKeyDown={event => {
            if (event.key !== "Enter" || event.shiftKey || event.repeat || composing.current || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (canStart) event.currentTarget.form?.requestSubmit();
          }} />
        <div className="chat-composer-actions">
          {receipt?.taskId && receipt.state !== "started" && <button type="button" className="sync-secondary" onClick={() => onStarted(receipt.taskId!)}>打开已创建的会话</button>}
          <button type="submit" className="chat-send" aria-label={attempt ? "重试新建请求" : "创建并发送"} title={attempt ? "重试新建请求" : "创建并发送"}
            disabled={attempt ? posting || !error || !!receipt : !canStart}><ArrowUp size={17} aria-hidden="true" /></button>
        </div>
      </div>
      {error ? <p className="chat-error" role="alert">{error}</p>
        : !target ? <p className="chat-hint">没有支持启动该工具的在线电脑。</p>
        : !attempt && !options ? <p className="chat-hint" role="status">正在读取启动选项…</p> : null}
    </form>
  </ChatWindow>;
}
