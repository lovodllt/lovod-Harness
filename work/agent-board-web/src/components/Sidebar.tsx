import { Layers, Plug, ChevronRight, Settings2 } from "lucide-react";
import type { TaskStatus, Tool, ToolId } from "../types";
import { STATUS_ORDER, STATUS_LABEL, TOOL_META } from "../format";
import { StatusDot, ToolMark } from "./ui";

type Props = {
  tools: (Tool & { unreadFailureCount: number })[];
  selected: ToolId | "all";
  onSelect: (t: ToolId | "all") => void;
  onSettings?: () => void;
  onSessionSettings: () => void;
  apiEnabled: boolean;
};

function total(c: Record<TaskStatus, number>) {
  return STATUS_ORDER.reduce((a, s) => a + (c[s] ?? 0), 0);
}

function StackBar({ counts }: { counts: Record<TaskStatus, number> }) {
  const sum = total(counts) || 1;
  return (
    <div className="stackbar" aria-hidden>
      {STATUS_ORDER.map((s) => counts[s] ? <span key={s} className={`bg-${s}`} style={{ width: `${(counts[s] / sum) * 100}%` }} /> : null)}
    </div>
  );
}

export function Sidebar({ tools, selected, onSelect, onSettings, onSessionSettings, apiEnabled }: Props) {
  const all = tools.reduce((acc, t) => {
    for (const s of STATUS_ORDER) acc[s] = (acc[s] ?? 0) + (t.counts[s] ?? 0);
    return acc;
  }, {} as Record<TaskStatus, number>);

  return (
    <nav className="sidebar" aria-label="AI 工具">
      <div className="side-title">AI 工具</div>
      <button className={`tool-item${selected === "all" ? " active" : ""}`} onClick={() => onSelect("all")}>
        <span className="toolmark tm-all"><Layers size={14} /></span>
        <span className="tool-body">
          <span className="tool-name">全部</span>
          <span className="tool-sub">{tools.length} 个工具</span>
        </span>
        <span className="tool-count">{total(all)}</span>
      </button>
      {tools.map((t) => {
        const attention = (t.counts["needs-you"] ?? 0) + t.unreadFailureCount;
        return (
          <button key={t.id} className={`tool-item${selected === t.id ? " active" : ""}`} onClick={() => onSelect(t.id)}>
            <ToolMark tool={t.id} />
            <span className="tool-body">
              <span className="tool-name">
                {TOOL_META[t.id]?.name ?? t.name}
                {attention > 0 && <span className="badge-attn" title="需要关注">{attention}</span>}
              </span>
              <span className="tool-sub" title={t.surfaces.join(" · ")}>{t.surfaces.join(" · ") || "未识别端"}</span>
              <StackBar counts={t.counts} />
            </span>
            <span className="tool-count">{total(t.counts)}</span>
          </button>
        );
      })}

      {onSettings && <button type="button" className="tool-item api-entry" title="API 接入" aria-label="API 接入" aria-haspopup="dialog" onClick={onSettings}>
        <span className="toolmark tm-all"><Plug size={15} /></span>
        <span className="tool-body">
          <span className="tool-name">API 接入</span>
          <span className="tool-sub">{apiEnabled ? "AI 总结已启用" : "规则总结"}</span>
        </span>
        <ChevronRight size={13} className="api-chevron" aria-hidden="true" />
      </button>}
      <button type="button" className="tool-item api-entry session-settings-entry" aria-label="会话设置" aria-haspopup="dialog" onClick={onSessionSettings}>
        <span className="toolmark tm-all"><Settings2 size={15} /></span>
        <span className="tool-body"><span className="tool-name">会话设置</span></span>
        <ChevronRight size={13} className="api-chevron" aria-hidden="true" />
      </button>
      <div className="legend">
        {STATUS_ORDER.map((s) => (
          <span key={s}><StatusDot status={s} pulse={false} />{STATUS_LABEL[s]}</span>
        ))}
      </div>
    </nav>
  );
}
