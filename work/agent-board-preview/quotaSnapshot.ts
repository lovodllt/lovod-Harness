import type { QuotaWindow, ToolQuotas } from './types.ts';

const quotaTools = ['codex', 'gemini', 'claude'] as const;

function compactWindow(raw: unknown, now: number): QuotaWindow | undefined {
  if (typeof raw !== 'object' || !raw) return;
  const { remainingPct, resetsAt } = raw as Partial<QuotaWindow>;
  if (typeof remainingPct !== 'number' || !Number.isFinite(remainingPct) || remainingPct < 0 || remainingPct > 100) return;
  if (resetsAt === undefined) return { remainingPct };
  if (Number.isSafeInteger(resetsAt) && resetsAt > now) return { remainingPct, resetsAt };
}

export function compactQuotas(raw: unknown, now = Date.now()): ToolQuotas | undefined {
  if (typeof raw !== 'object' || !raw) return;
  const quotas: ToolQuotas = {};
  const source = raw as ToolQuotas;
  for (const tool of quotaTools) {
    const entry = source[tool];
    if (!entry || !Number.isSafeInteger(entry.updatedAt) || entry.updatedAt <= 0
      || entry.updatedAt > now + 300_000) continue;
    const fiveHour = compactWindow(entry.fiveHour, now);
    const weekly = compactWindow(entry.weekly, now);
    if (fiveHour || weekly) quotas[tool] = { fiveHour, weekly, updatedAt: entry.updatedAt };
  }
  if (Object.keys(quotas).length) return quotas;
}
