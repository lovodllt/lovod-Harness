// 与 docs/需求与接口约定.md §3 保持一致
export type ToolId = "codex" | "claude" | "gemini" | "dsh";
export type TaskStatus = "working" | "needs-you" | "idle" | "finished" | "failed" | "unknown";

export type Tool = {
  id: ToolId;
  name: string;
  surfaces: string[];
  counts: Record<TaskStatus, number>;
};

export type StepKind =
  | "user" | "message" | "plan" | "command" | "edit" | "read" | "search"
  | "tool" | "agent" | "approval" | "wait" | "turn" | "error";

export type Step = {
  id: string;
  kind: StepKind;
  title: string;
  detail?: string;
  state: "running" | "done" | "failed" | "pending";
  at: number;
  durationMs?: number;
  command?: string;
  cwd?: string;
  exitCode?: number;
  output?: string;
  paths?: string[];
  diff?: { added: number; removed: number };
  text?: string;
  count?: number;
  turnId?: string;
};

export type PlanItem = { text: string; status: "done" | "active" | "pending" };

export type Task = {
  id: string;
  tool: ToolId;
  surface: string;
  title: string;
  project?: string;
  cwd?: string;
  status: TaskStatus;
  statusSince?: number;
  statusBasis?: string;
  waiting?: { reason: "permission" | "question" | "other"; text?: string };
  headline: string;
  headlineSource: "llm" | "rules";
  stage?: { task?: string; progress?: string; at?: number; source: "rules" | "llm" };
  goal?: string;
  plan?: PlanItem[];
  current?: Step;
  lastMessage?: { text: string; at: number };
  turn?: { startedAt: number; endedAt?: number; index?: number };
  stats: {
    commands: number; commandsFailed: number;
    filesChanged: number; toolCalls: number; subagents: number; searches: number;
  };
  files?: { path: string; op: "add" | "modify" | "delete" | "unknown" }[];
  tokens?: { input?: number; output?: number; contextPct?: number };
  depth: "full" | "partial" | "session-only";
  updatedAt: number;
};

export type Snapshot = {
  generatedAt: number;
  summarizer: {
    mode: "rules" | "llm"; model?: string; error?: string;
    succeeded?: number; failed?: number;
    lastFailure?: { at: number; message: string }; lastSuccessMs?: number;
  };
  tools: Tool[];
  tasks: Task[];
};

export type Timeline = { id: string; steps: Step[]; truncated: boolean };
