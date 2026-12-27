import { collectAllUsage, readPricing, readT3Settings } from "./collectors.js";
import { readLimits } from "./limits.js";
import { skillCoverage } from "./skill.js";
import { aggregateRecords } from "./usage.js";

const SECRET_LEAK_PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]{12,}/,
  /sk-proj-[A-Za-z0-9_-]{12,}/,
  /ya29\.[A-Za-z0-9._-]{20,}/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /go-keyring-(?:base64|encoded):/,
  /"(?:access_token|refresh_token|client_secret|id_token|z_ai_api_key)"\s*:/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function windowBoundsFor(days, untilMs = Date.now()) {
  if (days === 1) return { sinceMs: untilMs - 86400000, untilMs };
  const start = new Date(untilMs);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  return { sinceMs: start.getTime(), untilMs };
}

export function sanitizeAccountLimit(account) {
  return {
    id: String(account.id),
    provider: String(account.provider),
    label: String(account.label ?? account.provider),
    checkedAt: account.checkedAt ?? null,
    windows: (account.windows ?? []).map((w) => ({
      id: w.id,
      label: w.label,
      kind: w.kind,
      usedPercent: w.usedPercent,
      ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
      ...(w.windowDurationMins !== undefined ? { windowDurationMins: w.windowDurationMins } : {}),
      ...(w.used !== undefined ? { used: w.used } : {}),
      ...(w.limit !== undefined ? { limit: w.limit } : {}),
      ...(w.remaining !== undefined ? { remaining: w.remaining } : {}),
      ...(w.unit !== undefined ? { unit: w.unit } : {}),
    })),
    unavailable: account.unavailable
      ? { reason: account.unavailable.reason, message: account.unavailable.message }
      : null,
    ...(account.stale ? { stale: { reason: account.stale.reason } } : {}),
    externalUsage: account.externalUsage?.url
      ? { label: account.externalUsage.label, url: account.externalUsage.url }
      : null,
    source: account.source ?? null,
    renewal: account.renewal ?? null,
  };
}

function sanitizeSource(source) {
  return {
    id: source.id,
    label: source.label,
    status: source.status,
    message: source.message ?? null,
    updatedAt: source.updatedAt ?? null,
    ...(source.files !== undefined ? { files: source.files } : {}),
    ...(source.records !== undefined ? { records: source.records } : {}),
  };
}

export function assertNoSecretLeaks(payload) {
  const serialized = JSON.stringify(payload);
  for (const pattern of SECRET_LEAK_PATTERNS) {
    if (pattern.test(serialized)) {
      throw new Error("Refusing to sync: payload matched a credential/secret pattern.");
    }
  }
  return serialized;
}

export async function buildSyncPayload({
  machineId,
  machineLabel,
  platform = `${process.platform}-${process.arch}`,
  includeLimits = true,
  usageDays = [1, 7, 30, 90],
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  force = false,
} = {}) {
  const settings = readT3Settings();
  const payload = {
    machineId,
    machineLabel: machineLabel || machineId,
    platform,
    skill: skillCoverage({ settings }),
  };

  const validDays = [...new Set(usageDays.map(Number).filter((d) => [1, 7, 30, 90].includes(d)))];

  if (includeLimits && validDays.length === 0) {
    const limits = await readLimits(settings, force);
    payload.limits = limits.map(sanitizeAccountLimit);
    assertNoSecretLeaks(payload);
    return payload;
  }

  const untilMs = Date.now();
  const maxDays = validDays.length > 0 ? Math.max(...validDays) : 7;
  const maxSinceMs = windowBoundsFor(maxDays, untilMs).sinceMs;

  const pricing = readPricing(settings);
  const [collected, limits] = await Promise.all([
    validDays.length > 0 ? collectAllUsage(settings, maxSinceMs, force) : Promise.resolve({ records: [], sources: [], multiAccountProviders: new Set() }),
    includeLimits ? readLimits(settings, force) : Promise.resolve(null),
  ]);

  if (includeLimits && limits) {
    payload.limits = limits.map(sanitizeAccountLimit);
  }

  if (validDays.length > 0) {
    const sources = collected.sources.map(sanitizeSource);
    const records = collected.records;
    const usage = {};
    for (const days of validDays) {
      const { sinceMs } = windowBoundsFor(days, untilMs);
      const aggregated = aggregateRecords(records, {
        sinceMs,
        untilMs,
        timeZone,
        rates: pricing.rates,
        overrides: pricing.overrides,
        aliases: pricing.aliases,
        modelFilter: pricing.modelFilter,
        multiAccountProviders: collected.multiAccountProviders,
      });
      usage[String(days)] = {
        ...aggregated,
        sources,
        meta: {
          readAt: new Date(untilMs).toISOString(),
          sinceMs,
          untilMs,
          timeZone,
          pricingFetchedAt: pricing.fetchedAt,
          liveLimits: process.env.DASHBOARD_LIVE_LIMITS !== "0",
          recordsScanned: records.length,
        },
      };
    }
    payload.usage = usage;
  }

  assertNoSecretLeaks(payload);
  return payload;
}
