import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Monitor, Moon, Search, Sun, WifiOff, Sparkles, Radar } from "lucide-react";
import { DEMO, useSnapshot, useTimeline } from "./api";
import { demoSnapshot } from "./mock";
import type { Task, TaskStatus, ToolId } from "./types";
import { ago, STATUS_LABEL, STATUS_ORDER } from "./format";
import { Sidebar } from "./components/Sidebar";
import { TaskList } from "./components/TaskList";
import { TaskDetail } from "./components/TaskDetail";
import { StatusDot } from "./components/ui";
import { ApiSettings } from "./components/ApiSettings";
import { SyncDevices } from "./components/SyncDevices";
import { SessionSettings } from "./components/SessionSettings";
import { BYTES_PER_KIB, readSessionPreferences, saveSessionPreferences, sessionIsVisible } from "./sessionPreferences";

type StatusFilter = "live" | "attention" | "working" | "idle" | "finished" | "all";
const STATUS_FILTERS: { id: StatusFilter; label: string; match: (s: TaskStatus) => boolean }[] = [
  { id: "live", label: "未关闭", match: (s) => s !== "finished" },
  { id: "attention", label: "需关注", match: (s) => s === "needs-you" || s === "failed" },
  { id: "working", label: "工作中", match: (s) => s === "working" },
  { id: "idle", label: "空闲", match: (s) => s === "idle" || s === "unknown" },
  { id: "finished", label: "已关闭", match: (s) => s === "finished" },
  { id: "all", label: "全部", match: () => true },
];

function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

function useTheme() {
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    (new URLSearchParams(location.search).get("theme") as "light" | "dark") ||
    (localStorage.getItem("board-theme") as "light" | "dark") ||
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem("board-theme", theme); }, [theme]);
  return [theme, setTheme] as const;
}

export default function App() {
  const snap = useSnapshot();
  const offline = !snap.data && !!snap.error;
  const data = snap.data ?? (offline ? demoSnapshot() : undefined);
  const now = useNow();
  const [theme, setTheme] = useTheme();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sessionSettingsOpen, setSessionSettingsOpen] = useState(false);
  const [preferences, setPreferences] = useState(readSessionPreferences);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [device, setDevice] = useState("all");
  const [mobileDetail, setMobileDetail] = useState(() => new URLSearchParams(location.search).has("task"));

  const [tool, setTool] = useState<ToolId | "all">("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("live");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(() => new URLSearchParams(location.search).get("task"));
  const summary = data?.summarizer;
  const summaryLabel = summary?.mode !== "llm" ? "规则总结" : summary.error
    ? (summary.succeeded ? "AI 总结部分回退" : "AI 总结异常") : "AI 总结";
  const summaryHint = summary?.mode === "llm" ? [
    summary.model,
    summary.failed ? `${summary.failed} 条任务暂用规则总结` : undefined,
    summary.lastFailure ? `最近一次失败：${summary.lastFailure.message} · ${ago(summary.lastFailure.at, now)}` : summary.error,
  ].filter(Boolean).join("\n") : "规则提炼，未配置 LLM";

  const visible = useMemo(() => (data?.tasks ?? []).filter(task => sessionIsVisible(task, now, preferences.historyDays)),
    [data, now, preferences.historyDays]);
  const devices = data?.devices;
  const readOnly = data?.readOnly === true;
  const actualDevice = devices?.some(item => item.id === device) ? device : "all";
  const deviceTasks = useMemo(() => visible.filter(task => actualDevice === "all" || task.deviceId === actualDevice), [visible, actualDevice]);

  const filtered = useMemo(() => {
    const f = STATUS_FILTERS.find((x) => x.id === statusFilter)!;
    const q = query.trim().toLowerCase();
    return deviceTasks.filter((t) =>
      (tool === "all" || t.tool === tool) && f.match(t.status) &&
      (!q || [t.title, t.headline, t.stage?.task, t.stage?.progress, t.project, t.goal, t.cwd].some((v) => v?.toLowerCase().includes(q))));
  }, [deviceTasks, tool, statusFilter, query]);

  // 选择不在列表里时，自动选第一条
  useEffect(() => {
    if (data && (!selectedId || !deviceTasks.some((t) => t.id === selectedId))) {
      setSelectedId(filtered[0]?.id ?? null);
    }
  }, [filtered, selectedId, deviceTasks, data]);

  useEffect(() => {
    const u = new URL(location.href);
    if (selectedId) u.searchParams.set("task", selectedId); else u.searchParams.delete("task");
    history.replaceState(null, "", u);
  }, [selectedId]);

  // j/k 键盘切换
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (settingsOpen || document.querySelector("dialog[open]")
        || (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable]"))) return;
      if (e.key === "/") { e.preventDefault(); document.getElementById("q")?.focus(); return; }
      if (e.key !== "j" && e.key !== "k" && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const i = filtered.findIndex((t) => t.id === selectedId);
      const n = e.key === "j" || e.key === "ArrowDown" ? Math.min(filtered.length - 1, i + 1) : Math.max(0, i - 1);
      if (filtered[n]) { e.preventDefault(); setSelectedId(filtered[n].id); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtered, selectedId, settingsOpen]);

  const selected: Task | undefined = deviceTasks.find((t) => t.id === selectedId);
  const timeline = useTimeline(selected?.deviceOnline === false ? null : selected?.id ?? null, preferences.timelineKiB * BYTES_PER_KIB);

  const totals = useMemo(() => {
    const c: Record<TaskStatus, number> = { "needs-you": 0, working: 0, failed: 0, idle: 0, unknown: 0, finished: 0 };
    for (const t of deviceTasks) if (t.deviceOnline !== false) c[t.status]++;
    return c;
  }, [deviceTasks]);

  const sidebarTools = useMemo(() => (data?.tools ?? []).map((tool) => {
    const counts = Object.fromEntries(STATUS_ORDER.map((status) => [status, 0])) as Record<TaskStatus, number>;
    for (const task of deviceTasks) if (task.tool === tool.id) counts[task.status]++;
    return { ...tool, counts };
  }), [data, deviceTasks]);

  const filterCount = (id: StatusFilter) => {
    const f = STATUS_FILTERS.find((x) => x.id === id)!;
    return deviceTasks.filter((t) => (tool === "all" || t.tool === tool) && f.match(t.status)).length;
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><Radar size={18} /><span>LOVOD-Lookout</span></div>
        <div className="kpis">
          {(["needs-you", "working", "failed", "idle"] as TaskStatus[]).map((s) => (
            <button key={s} className={`kpi kpi-${s}${totals[s] ? "" : " zero"}`}
              onClick={() => setStatusFilter(s === "needs-you" || s === "failed" ? "attention" : s === "working" ? "working" : "idle")}>
              <StatusDot status={s} /><b>{totals[s]}</b>{STATUS_LABEL[s]}
            </button>
          ))}
        </div>
        <div className="top-right">
          <div className="search">
            <Search size={14} />
            <input id="q" placeholder="搜索任务、项目、请求…  /" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          {summary && (
            <span className={`summ${summary.error ? " err" : ""}`} title={summaryHint}>
              <Sparkles size={12} />{summaryLabel}
            </span>
          )}
          <span className={`live${offline ? " off" : ""}`} title={snap.error}>
            {offline ? <><WifiOff size={12} />后端未连接 · 演示数据</> : DEMO ? "演示数据" : <><i />{snap.at ? `${ago(snap.at, now)}同步` : "连接中"}</>}
          </span>
          {devices && !readOnly && <button className="icon-btn sync-top-entry" type="button" onClick={() => setDevicesOpen(true)} title="设备管理" aria-label="设备管理" aria-haspopup="dialog">
            <Monitor size={16} /><strong>设备管理</strong><span>{devices.filter(item => item.online).length}/{devices.length}</span>
          </button>}
          <button className="icon-btn lg" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} title="切换主题">
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      {!data ? (
        <div className="boot"><div className="spinner" style={{ width: 22, height: 22 }} />正在读取本机 AI 会话…</div>
      ) : (
        <main className="layout" data-mobile-detail={mobileDetail && !!selected}>
          <Sidebar tools={sidebarTools} selected={tool} onSelect={setTool}
            onSettings={readOnly ? undefined : () => setSettingsOpen(true)} apiEnabled={data.summarizer.mode === "llm"}
            onSessionSettings={() => setSessionSettingsOpen(true)} />
          <section className="list-pane">
            {devices && <div className="device-filter">
              <Monitor size={15} aria-hidden="true" />
              <select aria-label="筛选电脑" value={actualDevice} onChange={event => { setDevice(event.target.value); setMobileDetail(false); }}>
                <option value="all">所有电脑</option>
                {devices.map(item => <option key={item.id} value={item.id}>{item.name}{item.online ? "" : "（离线）"}</option>)}
              </select>
            </div>}
            <div className="filters">
              {STATUS_FILTERS.map((f) => (
                <button key={f.id} className={statusFilter === f.id ? "on" : ""} onClick={() => setStatusFilter(f.id)}>
                  {f.label}<span>{filterCount(f.id)}</span>
                </button>
              ))}
            </div>
            {data.tools.length ? <TaskList tasks={filtered} grouped={tool === "all"} selectedId={selectedId} onSelect={id => { setSelectedId(id); setMobileDetail(true); }} now={now} />
              : <div className="empty">本机暂未检测到 AI 工具。</div>}
          </section>
          <section className="detail-pane">
            {selected && <button type="button" className="mobile-back" onClick={() => setMobileDetail(false)}><ArrowLeft size={16} />任务列表</button>}
            {selected ? <TaskDetail key={selected.id} task={selected} timeline={timeline} now={now} messageLimit={preferences.userMessageLimit}
              connected={!snap.error && !DEMO && selected.deviceOnline !== false} /> : <div className="empty">选择左侧任务查看详情</div>}
          </section>
        </main>
      )}
      {settingsOpen && !readOnly && <ApiSettings onClose={() => setSettingsOpen(false)} />}
      {sessionSettingsOpen && <SessionSettings preferences={preferences} onClose={() => setSessionSettingsOpen(false)} onSave={value => {
        saveSessionPreferences(value);
        setPreferences(value);
        setSessionSettingsOpen(false);
      }} />}
      {devicesOpen && devices && !readOnly && <SyncDevices devices={devices} now={now} onClose={() => setDevicesOpen(false)} />}
    </div>
  );
}
