import { FileDiff, Sparkles, Terminal } from "lucide-react";
import type { Task, ToolId } from "../types";
import { ago, duration, TOOL_META } from "../format";
import { StatusDot, ToolMark } from "./ui";

type Props = {
  tasks: Task[];
  grouped: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  now: number;
};

function PlanMini({ task }: { task: Task }) {
  if (!task.plan?.length) return null;
  const done = task.plan.filter((p) => p.status === "done").length;
  const active = task.plan.some((p) => p.status === "active") ? 1 : 0;
  return (
    <span className="planmini" title={`计划 ${done}/${task.plan.length}`}>
      {task.plan.map((p, i) => <i key={i} className={`pm-${p.status}`} />)}
      <b>{Math.min(done + active, task.plan.length)}/{task.plan.length}</b>
    </span>
  );
}

function Row({ task, selected, onSelect, now }: { task: Task; selected: boolean; onSelect: () => void; now: number }) {
  const running = task.status === "working" && task.turn && !task.turn.endedAt;
  return (
    <button
      className={`task-row st-${task.status}${selected ? " selected" : ""}`}
      onClick={onSelect}
      aria-current={selected}
    >
      <div className="tr-top">
        <StatusDot status={task.status} />
        <span className="tr-title">{task.title}</span>
        <span className="tr-time" title={new Date(task.updatedAt).toLocaleString()}>{ago(task.updatedAt, now)}</span>
      </div>
      <div className={`tr-headline${task.status === "needs-you" ? " attn" : ""}`}>
        {task.headlineSource === "llm" && <Sparkles size={11} className="llm-mark" aria-label="AI 总结" />}
        {task.headline}
      </div>
      <div className="tr-meta">
        <span className="chip-soft">{task.surface}</span>
        {task.project && <span className="tr-proj" title={task.cwd}>{task.project}</span>}
        <PlanMini task={task} />
        <span className="tr-spacer" />
        {task.stats.commands > 0 && (
          <span className={`tr-stat${task.stats.commandsFailed ? " has-fail" : ""}`} title={`命令 ${task.stats.commands}，失败 ${task.stats.commandsFailed}`}>
            <Terminal size={11} />{task.stats.commands}{task.stats.commandsFailed ? <em>✕{task.stats.commandsFailed}</em> : null}
          </span>
        )}
        {task.stats.filesChanged > 0 && (
          <span className="tr-stat" title={`改动文件 ${task.stats.filesChanged}`}><FileDiff size={11} />{task.stats.filesChanged}</span>
        )}
        {running && <span className="tr-elapsed">{duration(now - task.turn!.startedAt)}</span>}
        {task.depth === "session-only" && <span className="tr-shallow" title="该工具暂未提供执行细节">浅</span>}
      </div>
    </button>
  );
}

export function TaskList({ tasks, grouped, selectedId, onSelect, now }: Props) {
  if (!tasks.length) {
    return <div className="empty">没有符合条件的任务</div>;
  }
  if (!grouped) {
    return (
      <div className="task-list">
        {tasks.map((t) => <Row key={t.id} task={t} selected={t.id === selectedId} onSelect={() => onSelect(t.id)} now={now} />)}
      </div>
    );
  }
  const groups = new Map<ToolId, Task[]>();
  for (const t of tasks) {
    if (!groups.has(t.tool)) groups.set(t.tool, []);
    groups.get(t.tool)!.push(t);
  }
  return (
    <div className="task-list">
      {Array.from(groups).map(([tool, list]) => (
        <section key={tool} className="group">
          <header className="group-head">
            <ToolMark tool={tool} size={18} />
            <span>{TOOL_META[tool]?.name ?? tool}</span>
            <span className="group-count">{list.length}</span>
          </header>
          {list.map((t) => <Row key={t.id} task={t} selected={t.id === selectedId} onSelect={() => onSelect(t.id)} now={now} />)}
        </section>
      ))}
    </div>
  );
}
