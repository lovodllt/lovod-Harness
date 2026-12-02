import { connectCodex, type CodexConnection } from './codexRpc.ts';
import type { SubscriptionQuota } from './types.ts';

const knownPlans = new Set([
  'free', 'go', 'plus', 'pro', 'prolite', 'promax', 'team', 'self_serve_business_prolite',
  'self_serve_business_usage_based', 'business', 'ent26', 'enterprise_cbp_automation',
  'enterprise_cbp_usage_based', 'enterprise', 'edu', 'edu_plus', 'edu_pro', 'sci', 'sci_plus',
]);

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

function officialEndpoint(value: unknown) {
  if (value == null) return true;
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && ['chatgpt.com', 'chat.openai.com', 'api.openai.com'].includes(url.hostname);
  } catch { return false; }
}

function usesSubscriptionProvider(config: Record<string, unknown>) {
  if (!officialEndpoint(config.chatgpt_base_url) || !officialEndpoint(config.openai_base_url)) return false;
  const id = config.model_provider ?? 'openai';
  if (typeof id !== 'string' || !id) return false;
  const definition = record(config.model_providers)?.[id];
  if (definition == null) return id === 'openai';
  const provider = record(definition);
  if (!provider || provider.requires_openai_auth !== true || !officialEndpoint(provider.base_url)) return false;
  const ownCredentials = ['env_key', 'experimental_bearer_token', 'auth', 'gateway_oauth', 'aws', 'credential_file'];
  const headerNames = [provider.http_headers, provider.env_http_headers].flatMap(value => Object.keys(record(value) ?? {}));
  return ownCredentials.every(key => provider[key] == null)
    && !headerNames.some(name => /^(?:authorization|(?:x-)?api-key)$/i.test(name));
}

export async function readCodexQuota(
  connect: () => Promise<Pick<CodexConnection, 'request' | 'close'>> = connectCodex,
): Promise<SubscriptionQuota | undefined> {
  let connection: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    connection = await connect();
    const login = record(await connection.request('account/read', { refreshToken: false }));
    const account = record(login?.account);
    if (account?.type !== 'chatgpt' || typeof account.planType !== 'string' || !knownPlans.has(account.planType)
      || !officialEndpoint(record(login?.workspaceRouting)?.backendOrigin)) return;

    const response = record(await connection.request('config/read', { includeLayers: false }));
    const config = record(response?.config);
    if (!config || !usesSubscriptionProvider(config)) return;

    const limits = record(await connection.request('account/rateLimits/read', null, 5000));
    const legacy = record(limits?.rateLimits);
    const bucket = record(record(limits?.rateLimitsByLimitId)?.codex)
      ?? (legacy?.limitId == null || legacy.limitId === 'codex' ? legacy : undefined);
    const quota: SubscriptionQuota = { updatedAt: Date.now() };
    for (const value of [bucket?.primary, bucket?.secondary]) {
      const window = record(value);
      const duration = window?.windowDurationMins;
      const key = duration === 300 ? 'fiveHour' : duration === 10_080 ? 'weekly' : undefined;
      const percent = window?.usedPercent;
      if (!key || quota[key] || typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) continue;
      const reset = window?.resetsAt;
      const resetsAt = typeof reset === 'number' && Number.isSafeInteger(reset * 1000) && reset > 0 ? reset * 1000 : undefined;
      if (resetsAt !== undefined && resetsAt <= quota.updatedAt) continue;
      quota[key] = { remainingPct: 100 - percent, ...(resetsAt !== undefined ? { resetsAt } : {}) };
    }
    if (quota.fiveHour || quota.weekly) return quota;
  } catch { /* Quota is optional and only displayed when its source can be verified. */ }
  finally { connection?.close(); }
}
