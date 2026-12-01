import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Link2, Monitor, Moon, Search, Sun, WifiOff, Sparkles, Radar } from "lucide-react";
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
import { buildTaskTree, expandedTasks, filterTaskTree, type TaskBranch } from "./taskTree";
import { dictation, type DictationStatus } from "./dictation";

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

export default function App({ onConnectionSettings }: { onConnectionSettings?: () => void }) {
  const snap = useSnapshot();
  const offline = !snap.data && !!snap.error;
  const data = snap.data ?? (offline && !onConnectionSettings ? demoSnapshot() : undefined);
  const now = useNow();
  const [theme, setTheme] = useTheme();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sessionSettingsOpen, setSessionSettingsOpen] = useState(false);
  const [voiceInput, setVoiceInput] = useState<DictationStatus>();
  const [voiceStatusError, setVoiceStatusError] = useState(false);
  const [preferences, setPreferences] = useState(readSessionPreferences);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [device, setDevice] = useState("all");
  const [mobileDetail, setMobileDetail] = useState(() => new URLSearchParams(location.search).has("task"));

  const [tool, setTool] = useState<ToolId | "all">("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("live");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(() => new URLSearchParams(location.search).get("task"));
  const [collapsedBranches, setCollapsedBranches] = useState(() => new Set<string>());

  useEffect(() => {
    let current = true;
    setVoiceStatusError(false);
    void dictation?.status().then(status => {
      if (current) setVoiceInput(status);
    }).catch(() => { if (current) setVoiceStatusError(true); });
    return () => { current = false; };
  }, [sessionSettingsOpen]);

  async function setVoiceEnabled(enabled: boolean) {
    if (dictation) setVoiceInput(await dictation.setEnabled(enabled, voiceInput?.androidSystem === true));
  }
  const summary = data?.summarizer;
  const summaryLabel = summary?.mode !== "llm" ? "规则总结" : summary.error
    ? (summary.succeeded ? "AI 总结部分回退" : "AI 总结异常") : "AI 总结";
  const summaryHint = summary?.mode === "llm" ? [
    summary.model,
    summary.failed ? `${summary.failed} 条任务暂用规则总结` : undefined,
    summary.lastFailure ? `最近一次失败：${summary.lastFailure.message} · ${ago(summary.lastFailure.at, now)}` : summary.error,
  ].filter(Boolean).join("\n") : "规则提炼，未配置 LLM";

  const devices = data?.devices;
  const readOnly = data?.readOnly === true;
  const syncStatus = data?.syncStatus;
  const canManageDevices = devices && !readOnly && (!syncStatus || syncStatus === "online");
  const actualDevice = devices?.some(item => item.id === device) ? device : "all";
  const allDeviceTasks = useMemo(() => (data?.tasks ?? []).filter(task => actualDevice === "all" || task.deviceId === actualDevice),
    [data, actualDevice]);
  const deviceTasks = useMemo(() => allDeviceTasks.filter(task => sessionIsVisible(task, now, preferences.historyDays)),
    [allDeviceTasks, now, preferences.historyDays]);
  const tree = useMemo(() => buildTaskTree(allDeviceTasks, deviceTasks), [allDeviceTasks, deviceTasks]);
  const groups = useMemo(() => {
    const f = STATUS_FILTERS.find((x) => x.id === statusFilter)!;
    const eligible = new Set(deviceTasks.filter(t => (tool === "all" || t.tool === tool) && f.match(t.status)).map(t => t.id));
    const groups = new Map<ToolId, TaskBranch[]>();
    for (const branch of filterTaskTree(tree.roots, eligible, query.trim().toLowerCase())) {
      const group = groups.get(branch.task.tool);
      if (group) group.push(branch);
      else groups.set(branch.task.tool, [branch]);
    }
    return [...groups];
  }, [tree, deviceTasks, tool, statusFilter, query]);
  const navigation = useMemo(() => groups.flatMap(([, branches]) => expandedTasks(branches, collapsedBranches)),
    [groups, collapsedBranches]);

  // 选择不在列表里时，自动选第一条
  useEffect(() => {
    if (data && (!selectedId || !tree.branches.has(selectedId))) {
      setSelectedId(navigation[0]?.id ?? null);
    }
  }, [navigation, selectedId, tree.branches, data]);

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
      let anchorId = selectedId;
      let i = navigation.findIndex(task => task.id === anchorId);
      while (i === -1 && anchorId) {
        anchorId = tree.parents.get(anchorId)?.id ?? null;
        i = navigation.findIndex(task => task.id === anchorId);
      }
      const n = e.key === "j" || e.key === "ArrowDown" ? Math.min(navigation.length - 1, i + 1) : Math.max(0, i - 1);
      if (navigation[n]) { e.preventDefault(); setSelectedId(navigation[n].id); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigation, selectedId, settingsOpen, tree.parents]);

  const selectedBranch = selectedId ? tree.branches.get(selectedId) : undefined;
  const selected: Task | undefined = selectedBranch?.task;
  const parentTask = selectedId ? tree.parents.get(selectedId) : undefined;
  const timeline = useTimeline(selected?.deviceOnline === false ? null : selected?.id ?? null, preferences.timelineKiB * BYTES_PER_KIB);

  function selectTask(id: string) {
    const ancestors: string[] = [];
    for (let parent = tree.parents.get(id); parent; parent = tree.parents.get(parent.id)) {
      ancestors.push(parent.id);
    }
    if (ancestors.some(parent => collapsedBranches.has(parent))) {
      setCollapsedBranches(current => {
        const next = new Set(current);
        for (const parent of ancestors) next.delete(parent);
        return next;
      });
    }
    setSelectedId(id);
    setMobileDetail(true);
  }

  function toggleBranch(id: string) {
    setCollapsedBranches(current => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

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
    <div className={onConnectionSettings ? "app app-android" : "app"}>
      <header className="topbar">
        <div className="brand"><Radar size={18} /><span>lovod-lookout</span></div>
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
          <span className={`live${offline || syncStatus === "offline" ? " off" : ""}`} title={snap.error}>
            {offline ? <><WifiOff size={12} />{onConnectionSettings ? "看板离线" : "后端未连接 · 演示数据"}</>
              : syncStatus === "offline" ? <><WifiOff size={12} />远程同步暂不可用</>
              : syncStatus === "connecting" ? "正在连接同步主机"
              : DEMO ? "演示数据" : <><i />{snap.at ? `${ago(snap.at, now)}同步` : "连接中"}</>}
          </span>
          {canManageDevices && <button className="icon-btn sync-top-entry" type="button" onClick={() => setDevicesOpen(true)} title="设备管理" aria-label="设备管理" aria-haspopup="dialog">
            <Monitor size={16} /><strong>设备管理</strong><span>{devices.filter(item => item.online).length}/{devices.length}</span>
          </button>}
          {onConnectionSettings && <button type="button" className="icon-btn connection-entry" onClick={onConnectionSettings}
            title="连接设置" aria-label="连接设置" aria-haspopup="dialog">{snap.error ? <WifiOff size={17} /> : <Link2 size={17} />}</button>}
          <button className="icon-btn lg" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} title="切换主题">
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      {!data ? (
        offline && onConnectionSettings
          ? <div className="boot"><WifiOff size={22} /><p>看板离线。请检查 Tailscale 和同步主机。</p>
            <button className="sync-secondary" onClick={onConnectionSettings}>连接设置</button></div>
          : <div className="boot"><div className="spinner" style={{ width: 22, height: 22 }} />
            {onConnectionSettings ? "正在连接看板…" : "正在读取本机 AI 会话…"}</div>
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
            {data.tools.length ? <TaskList groups={groups} grouped={tool === "all"} selectedId={selectedId} onSelect={selectTask} now={now}
              collapsed={collapsedBranches} onToggleBranch={toggleBranch} />
              : <div className="empty">本机暂未检测到 AI 工具。</div>}
          </section>
          <section className="detail-pane">
            {selected && <button type="button" className="mobile-back" onClick={() => setMobileDetail(false)}><ArrowLeft size={16} />任务列表</button>}
            {selected ? <TaskDetail key={selected.id} task={selected} timeline={timeline} now={now} messageLimit={preferences.userMessageLimit}
              voiceInput={voiceInput}
              onVoiceSettings={onConnectionSettings ? () => setSessionSettingsOpen(true) : undefined}
              parentTask={parentTask} relatedTasks={selectedBranch?.children.map(branch => branch.task) ?? []} onSelectRelated={selectTask}
              connected={!snap.error && !DEMO && selected.deviceOnline !== false} /> : <div className="empty">选择左侧任务查看详情</div>}
          </section>
        </main>
      )}
      {settingsOpen && !readOnly && <ApiSettings onClose={() => setSettingsOpen(false)} />}
      {sessionSettingsOpen && <SessionSettings preferences={preferences} voiceInput={voiceInput} voiceStatusError={voiceStatusError}
        onVoiceToggle={setVoiceEnabled} onClose={() => setSessionSettingsOpen(false)} onSave={value => {
        saveSessionPreferences(value);
        setPreferences(value);
        setSessionSettingsOpen(false);
      }} />}
      {devicesOpen && canManageDevices && <SyncDevices devices={devices} now={now} onClose={() => setDevicesOpen(false)} />}
    </div>
  );
}
