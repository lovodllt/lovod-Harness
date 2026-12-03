import { useId, useLayoutEffect, useRef, type ReactNode, type SyntheticEvent } from "react";
import { ChevronDown, X } from "lucide-react";
import type { SessionModel, ToolId } from "../types";
import { ToolMark } from "./ui";

export function ChatWindow({ open, tool, title, meta, children, onClose, onCancel, closeDisabled }: {
  open: boolean; tool: ToolId; title: string; meta?: ReactNode; children: ReactNode;
  onClose: () => void; onCancel?: (event: SyntheticEvent<HTMLDialogElement>) => void; closeDisabled?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const panel = dialog.current;
    if (open && panel && !panel.open) panel.showModal();
    if (!open && panel?.open) panel.close();
  }, [open]);

  return <dialog className="chat-window" ref={dialog} aria-labelledby={titleId} onCancel={event => {
    if (onCancel) { onCancel(event); return; }
    event.preventDefault();
    if (!closeDisabled) onClose();
  }} onClose={event => { if (!event.currentTarget.open) onClose(); }}>
    {open && <div className="chat-shell">
      <header className="chat-header">
        <ToolMark tool={tool} size={36} />
        <div className="chat-heading">
          <h2 id={titleId} title={title}>{title}</h2>
          {meta && <div>{meta}</div>}
        </div>
        <button type="button" className="icon-btn chat-close" aria-label="关闭会话窗口" disabled={closeDisabled} onClick={onClose}><X size={19} /></button>
      </header>
      {children}
    </div>}
  </dialog>;
}

const effortLabels: Record<string, string> = { none: "无", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最高" };
export const effortName = (effort: string) => effortLabels[effort] ?? effort;

export function ChatSelect({ label, value, disabled, onChange, children }: {
  label: string; value: string; disabled?: boolean; onChange: (value: string) => void; children: ReactNode;
}) {
  return <label className="chat-config-field">
    <span>{label}</span>
    <span className="chat-config-select">
      <select aria-label={label} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>{children}</select>
      <ChevronDown size={13} aria-hidden="true" />
    </span>
  </label>;
}

export function ModelControls({ models, model, effort, disabled, onModel, onEffort, defaults, emptyLabel }: {
  models: SessionModel[]; model: string; effort: string; disabled?: boolean; defaults?: boolean; emptyLabel?: string;
  onModel: (model: string) => void; onEffort: (effort: string) => void;
}) {
  const selected = models.find(item => item.id === model);
  const efforts = selected?.efforts ?? [];
  return <>
    <ChatSelect label="模型" value={model} disabled={disabled || !models.length} onChange={onModel}>
      {(defaults || !model) && <option value="">{emptyLabel ?? "默认模型"}</option>}
      {model && !selected && <option value={model}>{model}</option>}
      {models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </ChatSelect>
    <ChatSelect label="思考强度" value={effort} disabled={disabled || !efforts.length} onChange={onEffort}>
      <option value="" disabled={!defaults && efforts.length > 0}>
        {emptyLabel ?? (selected?.defaultEffort ? `默认（${effortName(selected.defaultEffort)}）` : "默认")}
      </option>
      {effort && !efforts.includes(effort) && <option value={effort} disabled>{effortName(effort)}</option>}
      {efforts.map(item => <option key={item} value={item}>{effortName(item)}</option>)}
    </ChatSelect>
  </>;
}
