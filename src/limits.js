import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import * as Toml from "smol-toml";
import { config } from "./config.js";
import { attachRenewals } from "./renewals.js";
import { clampPercent, isoDate, readJson } from "./util.js";

const execFileAsync = promisify(execFile);
const ANTIGRAVITY_DAILY_ENDPOINT = "https://daily-cloudcode-pa.googleapis.com";
const ANTIGRAVITY_PROD_ENDPOINT = "https://cloudcode-pa.googleapis.com";
const ANTIGRAVITY_SUMMARY_WINDOW_MINS = { "5h": 300, weekly: 10080 };

const KIMI_DEFAULT_OAUTH = "https://auth.kimi.com";
const KIMI_DEFAULT_BASE = "https://api.kimi.com/coding/v1";
const KIMI_WINDOWS = [
  { key: "limit_5h", label: "5-hour", kind: "session", minutes: 300 },
  { key: "limit_7d", label: "Weekly", kind: "weekly", minutes: 10080 },
  { key: "limit_month_total", label: "Monthly", kind: "monthly", minutes: 43200 },
];
const UNIT_MINUTES = { TIME_UNIT_MINUTE: 1, TIME_UNIT_HOUR: 60, TIME_UNIT_DAY: 1440, TIME_UNIT_WEEK: 10080 };

const providerName = (driver) => ({
  claudeAgent: "claude",
  codex: "codex",
  opencode: "opencode",
  grok: "grok",
  cursor: "cursor",
  antigravity: "antigravity",
  pi: "pi",
  muse: "muse",
}[driver] ?? driver);

function mapWindow(raw) {
  if (!raw || typeof raw !== "object" || !raw.id || !raw.label) return null;
  return {
    id: String(raw.id),
    label: String(raw.label),
    kind: ["session", "weekly", "monthly", "other"].includes(raw.kind) ? raw.kind : "other",
    usedPercent: clampPercent(raw.usedPercent),
    resetsAt: isoDate(raw.resetsAt),
    windowDurationMins: Number.isFinite(raw.windowDurationMins) ? raw.windowDurationMins : undefined,
    used: Number.isFinite(raw.used) ? raw.used : undefined,
    limit: Number.isFinite(raw.limit) ? raw.limit : undefined,
    remaining: Number.isFinite(raw.remaining) ? raw.remaining : undefined,
    unit: typeof raw.unit === "string" ? raw.unit : undefined,
  };
}

export function readT3Limits() {
  const accounts = [];
  let entries = [];
  try {
    entries = fs.readdirSync(config.t3Cache, { withFileTypes: true });
  } catch {
    return accounts;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const snapshot = readJson(path.join(config.t3Cache, entry.name));
    if (!snapshot?.instanceId) continue;
    const isAntigravityFallbackCandidate =
      snapshot.driver === "antigravity" && snapshot.enabled !== false && snapshot.installed !== false;
    if (!snapshot.usageLimits && !isAntigravityFallbackCandidate) continue;
    const limits = snapshot.usageLimits ?? {};
    accounts.push({
      id: `t3:${snapshot.instanceId}`,
      provider: providerName(snapshot.driver),
      label: snapshot.displayName ?? snapshot.instanceId,
      instanceId: snapshot.instanceId,
      driver: snapshot.driver,
      checkedAt: isoDate(limits.checkedAt) ?? isoDate(snapshot.checkedAt),
      windows: (limits.windows ?? []).map(mapWindow).filter(Boolean),
      unavailable: limits.unavailable ?? null,
      externalUsage: limits.externalUsage ?? null,
      source: "T3 provider cache",
    });
  }
  return accounts;
}

function instanceEntries(settings, agentIds) {
  return Object.entries(settings.providerInstances ?? {}).filter(([, instance]) =>
    instance?.driver === "acpRegistry" && agentIds.has(instance?.config?.agentId));
}

function instanceEnvironment(instance) {
  const environment = {};
  const entries = Array.isArray(instance?.environment) ? instance.environment : [];
  for (const entry of entries) {
    if (entry?.name && typeof entry.value === "string" && entry.valueRedacted !== true) {
      environment[entry.name] = entry.value;
    }
  }
  return environment;
}

async function fetchJson(url, headers, options = {}) {
  const response = await fetch(url, {
    method: options.method ?? "GET",
    headers: { Accept: "application/json", ...headers },
    ...(options.body !== undefined ? { body: options.body } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  const text = await response.text();
  if (text.length > 256 * 1024) throw new Error("Provider quota response was too large.");
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error("Provider returned an invalid quota response.");
  }
  return { status: response.status, ok: response.ok, body };
}

const describeError = (error, fallback) => {
  if (!(error instanceof Error)) return fallback;
  const cause = error.cause instanceof Error ? error.cause : null;
  return cause ? `${error.message}: ${cause.code ?? cause.message}` : error.message;
};

const unavailable = (message, reason = "probeFailed") => ({
  checkedAt: new Date().toISOString(),
  windows: [],
  unavailable: { reason, message },
});

function zaiUrl(raw) {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" || url.username || url.password || url.port ||
    !["api.z.ai", "open.bigmodel.cn", "dev.bigmodel.cn"].includes(url.hostname)
  ) throw new Error("Quota lookup requires a supported Z.ai or BigModel HTTPS endpoint.");
  return new URL("/api/monitor/usage/quota/limit", url.origin).href;
}

function zaiWindows(body) {
  const envelope = body?.data ?? {};
  if (body?.success === false || (body?.code !== undefined && ![0, 200, "0", "200"].includes(body.code))) {
    throw new Error("Z.ai could not return Coding Plan quota.");
  }
  if (!Array.isArray(envelope.limits)) throw new Error("Z.ai returned no usable quota data.");
  const occurrences = new Map();
  const windows = [];
  for (const row of envelope.limits.slice(0, 64)) {
    if (!["CREDIT_LIMIT", "TOKENS_LIMIT", "TIME_LIMIT"].includes(row?.type)) continue;
    const used = Number.isFinite(row.currentValue) ? row.currentValue : undefined;
    const limit = Number.isFinite(row.usage) ? row.usage : undefined;
    const percentage = Number.isFinite(row.percentage)
      ? row.percentage
      : used !== undefined && limit > 0 ? used / limit * 100 : undefined;
    if (percentage === undefined) continue;
    const count = Number.isFinite(row.number) ? row.number : undefined;
    const unitMinutes = { 3: 60, 4: 1440, 5: 43200, 6: 10080 }[String(row.unit)];
    const minutes = unitMinutes && count ? unitMinutes * count : undefined;
    const tool = row.type === "TIME_LIMIT";
    const base = `${row.type}-${row.unit ?? "unknown"}-${count ?? "unknown"}`.toLowerCase();
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    const durationLabel = minutes === undefined ? "" : minutes % 43200 === 0
      ? `${minutes / 43200}-month ` : minutes % 10080 === 0
        ? `${minutes / 10080}-week ` : minutes % 1440 === 0
          ? `${minutes / 1440}-day ` : `${minutes / 60}-hour `;
    windows.push({
      id: occurrence ? `${base}-${occurrence}` : base,
      label: `${durationLabel}${tool ? "MCP" : "Model"} quota`,
      kind: minutes === undefined ? "other" : minutes >= 43200 ? "monthly" : minutes >= 10080 ? "weekly" : "session",
      usedPercent: clampPercent(percentage),
      windowDurationMins: minutes,
      resetsAt: Number.isFinite(row.nextResetTime) && row.nextResetTime > 0 ? new Date(row.nextResetTime).toISOString() : undefined,
      used,
      limit,
      remaining: Number.isFinite(row.remaining) ? row.remaining : used !== undefined && limit !== undefined ? Math.max(0, limit - used) : undefined,
      unit: row.type === "CREDIT_LIMIT" ? "credits" : tool ? "calls" : undefined,
    });
  }
  if (windows.length === 0) throw new Error("Z.ai returned no usable quota data.");
  return windows;
}

// T3 keeps a sensitive provider variable out of settings.json ("valueRedacted": true) and stores
// it in its secret store instead (ServerSecretStore.ts). Read-only; never written or logged.
export function readT3ProviderSecret(instanceId, variable) {
  const encode = (value) => Buffer.from(value, "utf8").toString("base64url");
  const file = path.join(config.t3Userdata, "secrets", `provider-env-${encode(instanceId)}-${encode(variable)}.bin`);
  try {
    return fs.readFileSync(file, "utf8").trim() || null;
  } catch {
    return null;
  }
}

async function readZaiLimits(settings) {
  const found = instanceEntries(settings, new Set(["glm-acp-agent"]));
  const instance = found[0]?.[1];
  const environment = { ...instanceEnvironment(instance), ...process.env };
  const base = environment.ACP_GLM_BASE_URL ?? "https://api.z.ai/api/coding/paas/v4";
  const credentialsFile = path.join(environment.XDG_CONFIG_HOME ?? path.join(config.home, ".config"), "glm-acp-agent", "credentials.json");
  const key =
    environment.Z_AI_API_KEY ||
    readJson(credentialsFile)?.z_ai_api_key ||
    (found[0] ? readT3ProviderSecret(found[0][0], "Z_AI_API_KEY") : null);
  let host = "";
  try {
    host = new URL(base).hostname;
  } catch {
    return { id: "zai-live", provider: "zai", label: "Z.ai / GLM", ...unavailable("ACP_GLM_BASE_URL is not a valid URL.", "unsupported"), source: "Z.ai quota API" };
  }
  const externalUsage = { label: "Z.ai usage", url: host.endsWith("bigmodel.cn") ? "https://bigmodel.cn/coding-plan/personal/usage" : "https://z.ai/manage-apikey/coding-plan/personal/my-plan" };
  if (!key) return { id: "zai-live", provider: "zai", label: "Z.ai / GLM", ...unavailable("Set Z_AI_API_KEY or configure glm-acp-agent to read live limits.", "unsupported"), externalUsage, source: "Z.ai quota API" };
  try {
    const result = await fetchJson(zaiUrl(base), { Authorization: key });
    if ([401, 403].includes(result.status) || [401, 403, "401", "403"].includes(result.body?.code)) {
      return { id: "zai-live", provider: "zai", label: "Z.ai / GLM", ...unavailable("Z.ai rejected the stored API key.", "unsupported"), externalUsage, source: "Z.ai quota API" };
    }
    if (!result.ok) throw new Error(`Z.ai quota lookup failed (HTTP ${result.status}).`);
    return { id: "zai-live", provider: "zai", label: "Z.ai / GLM", checkedAt: new Date().toISOString(), windows: zaiWindows(result.body), unavailable: null, externalUsage, source: "Z.ai quota API" };
  } catch (error) {
    return { id: "zai-live", provider: "zai", label: "Z.ai / GLM", ...unavailable(describeError(error, "Z.ai quota lookup failed.")), externalUsage, source: "Z.ai quota API" };
  }
}

const nonNegative = (value) => {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  if (typeof value === "string" && !value.trim()) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
};

function kimiWindows(body) {
  const windows = new Map();
  for (const window of KIMI_WINDOWS) {
    const entry = body?.usages?.[window.key];
    const ratio = nonNegative(entry?.used_ratio);
    if (ratio === undefined) continue;
    windows.set(window.key, {
      id: window.key,
      label: window.label,
      kind: window.kind,
      usedPercent: clampPercent(ratio * 100),
      windowDurationMins: window.minutes,
      resetsAt: isoDate(entry.reset_time),
    });
  }
  for (const row of body?.limits ?? []) {
    const used = nonNegative(row?.detail?.used);
    const limit = nonNegative(row?.detail?.limit);
    const minutes = Number(row?.window?.duration) * (UNIT_MINUTES[row?.window?.timeUnit] ?? 0);
    if (used === undefined || !limit || !Number.isFinite(minutes) || minutes <= 0) continue;
    const known = KIMI_WINDOWS.find((window) => window.minutes === minutes);
    const id = known?.key ?? `kimi-window-${minutes}`;
    if (windows.has(id)) continue;
    windows.set(id, {
      id,
      label: known?.label ?? `${minutes}-minute`,
      kind: known?.kind ?? "other",
      usedPercent: clampPercent(used / limit * 100),
      windowDurationMins: minutes,
      resetsAt: isoDate(row.detail.resetTime),
      used,
      limit,
      remaining: Math.max(0, limit - used),
    });
  }
  return [...windows.values()];
}

function kimiBaseUrl(raw) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("Kimi limits require an HTTPS endpoint.");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

async function readKimiLimits(settings) {
  const found = instanceEntries(settings, new Set(["kimi-code", "kimi"]));
  const instance = found[0]?.[1];
  const environment = { ...instanceEnvironment(instance), ...process.env };
  const externalUsage = { label: "Kimi usage", url: "https://www.kimi.com/membership/subscription?tab=quota" };
  try {
    const home = environment.KIMI_CODE_HOME ?? config.kimiHome;
    const source = fs.existsSync(path.join(home, "config.toml")) ? fs.readFileSync(path.join(home, "config.toml"), "utf8") : "";
    const root = Toml.parse(source);
    const provider = root.providers?.["managed:kimi-code"] ?? {};
    if (provider.api_key || provider.api_key_env || provider.env?.KIMI_API_KEY) {
      return { id: "kimi-live", provider: "kimi", label: "Kimi Code", ...unavailable("Kimi API-key configurations do not report subscription limits.", "unsupported"), externalUsage, source: "Kimi managed API" };
    }
    const oauth = provider.oauth ?? {};
    if (oauth.storage && oauth.storage !== "file") {
      return { id: "kimi-live", provider: "kimi", label: "Kimi Code", ...unavailable("Kimi limits require file-based sign-in.", "unsupported"), externalUsage, source: "Kimi managed API" };
    }
    const baseUrl = (environment.KIMI_CODE_BASE_URL ?? provider.base_url ?? KIMI_DEFAULT_BASE).replace(/\/+$/, "");
    const oauthHost = (environment.KIMI_CODE_OAUTH_HOST ?? environment.KIMI_OAUTH_HOST ?? oauth.oauth_host ?? KIMI_DEFAULT_OAUTH).replace(/\/+$/, "");
    const slot = oauthHost === KIMI_DEFAULT_OAUTH && baseUrl === KIMI_DEFAULT_BASE
      ? "kimi-code"
      : `kimi-code-env-${crypto.createHash("sha256").update(JSON.stringify({ oauthHost, baseUrl })).digest("hex").slice(0, 16)}`;
    const token = readJson(path.join(home, "credentials", `${slot}.json`));
    if (!token?.access_token) {
      return { id: "kimi-live", provider: "kimi", label: "Kimi Code", ...unavailable("Sign in to Kimi Code to see its limits.", "unsupported"), externalUsage, source: "Kimi managed API" };
    }
    if (!Number.isFinite(token.expires_at)) {
      return { id: "kimi-live", provider: "kimi", label: "Kimi Code", ...unavailable("Kimi's stored sign-in has no expiry. Use Kimi once, then refresh.", "unsupported"), externalUsage, source: "Kimi managed API" };
    }
    if (token.expires_at - Date.now() / 1000 <= 30) {
      return { id: "kimi-live", provider: "kimi", label: "Kimi Code", ...unavailable("Kimi's stored access token is expiring. Use Kimi once to renew it, then refresh.", "unsupported"), externalUsage, source: "Kimi managed API" };
    }
    const base = kimiBaseUrl(baseUrl);
    const result = await fetchJson(`${base}/usages`, { Authorization: `Bearer ${token.access_token}` });
    if ([401, 403].includes(result.status)) {
      return { id: "kimi-live", provider: "kimi", label: "Kimi Code", ...unavailable("Kimi rejected its stored sign-in. Use Kimi once or sign in again.", "unsupported"), externalUsage, source: "Kimi managed API" };
    }
    if (result.status === 404) {
      return { id: "kimi-live", provider: "kimi", label: "Kimi Code", ...unavailable("This Kimi endpoint does not report plan limits.", "unsupported"), externalUsage, source: "Kimi managed API" };
    }
    if (!result.ok) throw new Error(`Kimi quota lookup failed (HTTP ${result.status}).`);
    const windows = kimiWindows(result.body);
    if (windows.length === 0 && result.body && typeof result.body === "object" && Object.keys(result.body).length === 0) {
      return { id: "kimi-live", provider: "kimi", label: "Kimi Code", ...unavailable("Kimi returned no plan limits for this account. Check that the subscription is active.", "unsupported"), externalUsage, source: "Kimi managed API" };
    }
    if (windows.length === 0) throw new Error("Kimi did not return usable quota information.");
    return { id: "kimi-live", provider: "kimi", label: "Kimi Code", checkedAt: new Date().toISOString(), windows, unavailable: null, externalUsage, source: "Kimi managed API" };
  } catch (error) {
    return { id: "kimi-live", provider: "kimi", label: "Kimi Code", ...unavailable(describeError(error, "Kimi quota lookup failed.")), externalUsage, source: "Kimi managed API" };
  }
}

// Mirrors T3's Antigravity quota probe (antigravityUsageLimits.ts), adding macOS Keychain fallback
// for oauth-personal when agy >= 1.5.18 stores credentials in the OS keyring instead of disk.
export function decodeGoKeyringSecret(raw) {
  let text = String(raw ?? "").trim();
  if (!text) return null;
  if (text.length >= 2 && text.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(text)) {
    const decoded = Buffer.from(text, "hex").toString("utf8");
    if (decoded.startsWith("go-keyring-") || decoded.trimStart().startsWith("{")) text = decoded.trim();
  }
  if (text.startsWith("go-keyring-base64:")) return Buffer.from(text.slice(18), "base64").toString("utf8");
  if (text.startsWith("go-keyring-encoded:")) return Buffer.from(text.slice(19), "hex").toString("utf8");
  return text;
}

export function parseAntigravityCliToken(raw, now = Date.now()) {
  const text = decodeGoKeyringSecret(raw);
  if (!text) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const token = parsed?.token && typeof parsed.token === "object" ? parsed.token : parsed;
  if (typeof token?.access_token !== "string" || !token.access_token) return null;
  const expiryMs = Date.parse(token.expiry ?? "");
  if (token.expiry && Number.isFinite(expiryMs) && expiryMs <= now + 60_000) {
    return { expired: true };
  }
  return {
    expired: false,
    accessToken: token.access_token,
    projectId: typeof parsed?.project_id === "string" ? parsed.project_id : undefined,
  };
}

function antigravityQuotaWindow(id, label, quota, kind = "other", windowDurationMins) {
  if (!Number.isFinite(quota?.remainingFraction)) return null;
  const resetsAt = isoDate(quota.resetTime);
  return {
    id,
    label,
    kind,
    usedPercent: clampPercent((1 - Math.max(0, Math.min(1, quota.remainingFraction))) * 100),
    ...(resetsAt ? { resetsAt } : {}),
    ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
  };
}

function antigravitySummaryResetTime(bucket, windowDurationMins, requestedAt) {
  const untouched =
    bucket.remainingFraction === 1 &&
    bucket.description === undefined &&
    windowDurationMins !== undefined &&
    Math.abs(Date.parse(bucket.resetTime ?? "") - requestedAt - windowDurationMins * 60_000) <= 60_000;
  return untouched ? undefined : bucket.resetTime;
}

export function antigravitySummaryWindows(summary, requestedAt) {
  const windows = new Map();
  const groups = summary?.groups?.some((group) => group?.buckets?.length)
    ? summary.groups
    : [{ buckets: summary?.buckets }];
  for (const group of groups ?? []) {
    for (const bucket of group?.buckets ?? []) {
      if (!bucket?.bucketId || bucket.disabled) continue;
      const family = bucket.bucketId.startsWith("gemini-argon-")
        ? group.displayName?.trim() || "Gemini Argon"
        : bucket.bucketId.startsWith("gemini-carbon-")
          ? group.displayName?.trim() || "Gemini Carbon"
          : bucket.bucketId.startsWith("gemini-")
            ? "Gemini"
            : bucket.bucketId.startsWith("3p-")
              ? "Claude & GPT (shared)"
              : group.displayName?.trim() || bucket.bucketId;
      const weekly = bucket.window === "weekly";
      const session = bucket.window === "5h";
      const windowDurationMins = ANTIGRAVITY_SUMMARY_WINDOW_MINS[bucket.window ?? ""];
      const window = antigravityQuotaWindow(
        bucket.bucketId,
        `${family} · ${weekly ? "Weekly" : session ? "5-hour" : bucket.displayName?.trim() || "Quota"}`,
        { ...bucket, resetTime: antigravitySummaryResetTime(bucket, windowDurationMins, requestedAt) },
        weekly ? "weekly" : session ? "session" : "other",
        windowDurationMins,
      );
      if (window) windows.set(window.id, window);
    }
  }
  return [...windows.values()];
}

function antigravityModelWindows(body) {
  const models = body?.models;
  if (!models || typeof models !== "object") return [];
  const windows = new Map();
  for (const [modelId, model] of Object.entries(models)) {
    const family =
      model?.modelProvider === "MODEL_PROVIDER_GOOGLE" || modelId.startsWith("gemini-")
        ? "Gemini"
        : model?.modelProvider === "MODEL_PROVIDER_ANTHROPIC" || modelId.startsWith("claude-")
          ? "Claude"
          : model?.modelProvider === "MODEL_PROVIDER_OPENAI" || modelId.startsWith("gpt-")
            ? "GPT"
            : undefined;
    if (!family) continue;
    for (const [suffix, quota] of [["quota", model?.quotaInfo], ["weekly", model?.weeklyQuotaInfo]]) {
      if (!quota) continue;
      const window = antigravityQuotaWindow(
        `${family.toLowerCase()}-${suffix}`,
        `${family} · ${suffix === "weekly" ? "Weekly" : "Reported quota"}`,
        quota,
        suffix === "weekly" ? "weekly" : "other",
        suffix === "weekly" ? 10080 : undefined,
      );
      if (!window) continue;
      const previous = windows.get(window.id);
      if (!previous || window.usedPercent > previous.usedPercent) windows.set(window.id, window);
    }
  }
  return [...windows.values()];
}

async function readMacKeychainSecret(service, account) {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/security",
      ["find-generic-password", "-s", service, "-a", account, "-w"],
      { timeout: 5000, maxBuffer: 64 * 1024 },
    );
    return stdout || null;
  } catch {
    return null;
  }
}

async function readAntigravityToken(instanceId) {
  const candidates = [];
  if (instanceId) {
    const key = crypto.createHash("sha256").update(String(instanceId)).digest("hex");
    candidates.push(path.join(config.t3Userdata, "providers", "antigravity", key, "antigravity-acp", "antigravity-oauth-token"));
  }
  candidates.push(path.join(config.geminiHome, "antigravity-acp", "antigravity-oauth-token"));
  candidates.push(path.join(config.geminiHome, "antigravity-cli", "antigravity-oauth-token"));
  let expiredFallback = null;
  for (const cliTokenPath of candidates) {
    try {
      if (fs.existsSync(cliTokenPath)) {
        const parsed = parseAntigravityCliToken(fs.readFileSync(cliTokenPath, "utf8"));
        if (parsed && !parsed.expired) return parsed;
        if (parsed?.expired && !expiredFallback) expiredFallback = parsed;
      }
    } catch {
      // Try next token location.
    }
  }
  const secret = await readMacKeychainSecret("gemini", "antigravity");
  if (!secret) return expiredFallback;
  return parseAntigravityCliToken(secret) ?? expiredFallback;
}

/* ---------- Standalone Claude Code & Codex CLI live limit readers ---------- */

function mapCodexRateWindow(id, raw) {
  if (!raw || typeof raw !== "object" || !Number.isFinite(raw.used_percent)) return null;
  const mins = Number.isFinite(raw.window_minutes) ? raw.window_minutes : undefined;
  const kind = mins !== undefined && mins >= 43200 ? "monthly" : mins !== undefined && mins >= 10080 ? "weekly" : "session";
  const label = kind === "monthly" ? "Monthly" : kind === "weekly" ? "Weekly" : mins ? `${Math.round(mins / 60)}-hour` : "Session";
  const resetsAt = Number.isFinite(raw.resets_at) && raw.resets_at > 0
    ? new Date(raw.resets_at > 1e12 ? raw.resets_at : raw.resets_at * 1000).toISOString()
    : undefined;
  return {
    id,
    label,
    kind,
    usedPercent: clampPercent(raw.used_percent),
    windowDurationMins: mins,
    resetsAt,
  };
}

export function readStandaloneCodexLimits() {
  let names;
  try {
    names = fs.readdirSync(config.codexSessions, { recursive: true });
  } catch {
    return null;
  }
  const files = [];
  for (const name of names) {
    const str = String(name);
    if (!str.endsWith(".jsonl")) continue;
    const full = path.join(config.codexSessions, str);
    try {
      const st = fs.statSync(full);
      if (st.isFile()) files.push({ file: full, mtimeMs: st.mtimeMs });
    } catch {
      // Ignore unreadable file.
    }
  }
  if (files.length === 0) return null;
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const entry of files.slice(0, 8)) {
    let text;
    try {
      text = fs.readFileSync(entry.file, "utf8");
    } catch {
      continue;
    }
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      if (!line || !line.includes('"rate_limits"')) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const rl = obj?.payload?.rate_limits;
      if (!rl || typeof rl !== "object") continue;
      const windows = [mapCodexRateWindow("primary", rl.primary), mapCodexRateWindow("secondary", rl.secondary)].filter(Boolean);
      if (windows.length === 0) continue;
      return {
        id: "standalone:codex",
        provider: "codex",
        label: "Codex",
        checkedAt: isoDate(obj.timestamp) ?? new Date(entry.mtimeMs).toISOString(),
        windows,
        unavailable: null,
        externalUsage: { label: "Codex usage", url: "https://chatgpt.com/codex/settings/usage" },
        source: "Codex CLI session",
      };
    }
  }
  return null;
}

async function readClaudeOAuthToken() {
  const credFiles = [
    path.join(config.claudeHome, ".credentials.json"),
    path.join(config.home, ".claude", ".credentials.json"),
  ];
  for (const file of credFiles) {
    const doc = readJson(file);
    const token = doc?.claudeAiOauth?.accessToken ?? doc?.accessToken;
    if (typeof token === "string" && token.trim()) return token.trim();
  }
  if (process.platform === "darwin") {
    const raw = await readMacKeychainSecret("Claude Code-credentials", process.env.USER ?? "");
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        const token = parsed?.claudeAiOauth?.accessToken ?? parsed?.accessToken;
        if (typeof token === "string" && token.trim()) return token.trim();
      } catch {
        // Ignore unparseable keychain blob.
      }
    }
  }
  return null;
}

function mapClaudeOAuthWindows(body) {
  if (!body || typeof body !== "object") return [];
  const specs = [
    { key: "five_hour", label: "Session", kind: "session", minutes: 300 },
    { key: "seven_day", label: "Weekly", kind: "weekly", minutes: 10080 },
    { key: "seven_day_opus", label: "Weekly · Opus", kind: "weekly", minutes: 10080 },
    { key: "seven_day_sonnet", label: "Weekly · Sonnet", kind: "weekly", minutes: 10080 },
    { key: "seven_day_fable", label: "Weekly · Fable", kind: "weekly", minutes: 10080 },
  ];
  const windows = [];
  for (const spec of specs) {
    const entry = body[spec.key];
    const util = entry?.utilization;
    if (typeof util !== "number" || !Number.isFinite(util)) continue;
    windows.push({
      id: spec.key,
      label: spec.label,
      kind: spec.kind,
      usedPercent: clampPercent(util),
      windowDurationMins: spec.minutes,
      resetsAt: isoDate(entry.resets_at),
    });
  }
  return windows;
}

async function readStandaloneClaudeLimits() {
  const token = await readClaudeOAuthToken();
  if (!token) return null;
  const externalUsage = { label: "Claude usage", url: "https://claude.ai/settings/usage" };
  try {
    const result = await fetchJson("https://api.anthropic.com/api/oauth/usage", {
      Authorization: `Bearer ${token}`,
      "anthropic-beta": "oauth-2025-04-20",
      "User-Agent": "agent-gauge/1.0",
    });
    if ([401, 403].includes(result.status)) {
      return {
        id: "standalone:claude",
        provider: "claude",
        label: "Claude Code",
        ...unavailable("Claude Code OAuth session expired. Run `claude` to refresh sign-in.", "unsupported"),
        externalUsage,
        source: "Claude Code OAuth API",
      };
    }
    if (!result.ok) throw new Error(`Claude quota lookup failed (HTTP ${result.status}).`);
    const windows = mapClaudeOAuthWindows(result.body);
    if (windows.length === 0) throw new Error("Claude returned no quota windows.");
    return {
      id: "standalone:claude",
      provider: "claude",
      label: "Claude Code",
      checkedAt: new Date().toISOString(),
      windows,
      unavailable: null,
      externalUsage,
      source: "Claude Code OAuth API",
    };
  } catch (error) {
    return {
      id: "standalone:claude",
      provider: "claude",
      label: "Claude Code",
      ...unavailable(describeError(error, "Claude quota lookup failed.")),
      externalUsage,
      source: "Claude Code OAuth API",
    };
  }
}

async function readAntigravityFallbackAccount(account, settings) {
  const instance = settings?.providerInstances?.[account.instanceId];
  const authMethod = instance?.config?.authMethod ?? "oauth-personal";
  if (authMethod !== "oauth-personal" && authMethod !== "oauth-business") return null;
  try {
    const token = await readAntigravityToken(account.instanceId);
    if (!token) return null;
    if (token.expired) {
      return {
        ...account,
        ...unavailable("Antigravity's saved sign-in has expired. Start an Antigravity turn to renew it, then refresh limits."),
        source: "Antigravity quota API",
      };
    }
    const endpoints = authMethod === "oauth-business"
      ? [ANTIGRAVITY_PROD_ENDPOINT, ANTIGRAVITY_DAILY_ENDPOINT]
      : [ANTIGRAVITY_DAILY_ENDPOINT, ANTIGRAVITY_PROD_ENDPOINT];
    const headers = {
      Authorization: `Bearer ${token.accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": `antigravity/hub/2.24.0 (aidev_client; os_type=${process.platform}; arch=${process.arch}; cl=963137146)`,
    };
    const payload = JSON.stringify(token.projectId ? { project: token.projectId } : {});
    const fetchWindows = async (operation, parse) => {
      const results = await Promise.all(endpoints.map(async (endpoint) => {
        const requestedAt = Date.now();
        try {
          const response = await fetchJson(`${endpoint}/v1internal:${operation}`, headers, {
            method: "POST",
            body: payload,
          });
          if (!response.ok) return [];
          return parse(response.body, requestedAt);
        } catch {
          return [];
        }
      }));
      const merged = new Map();
      for (const window of results.flat()) {
        if (!merged.has(window.id)) merged.set(window.id, window);
      }
      return [...merged.values()];
    };
    const summary = await fetchWindows("retrieveUserQuotaSummary", antigravitySummaryWindows);
    const windows = summary.length ? summary : await fetchWindows("fetchAvailableModels", antigravityModelWindows);
    if (windows.length === 0) return null;
    const kindRank = { session: 0, weekly: 1, monthly: 2, other: 3 };
    windows.sort((a, b) => (kindRank[a.kind] ?? 3) - (kindRank[b.kind] ?? 3) || a.label.localeCompare(b.label));
    return {
      ...account,
      checkedAt: new Date().toISOString(),
      windows,
      unavailable: null,
      source: "Antigravity quota API",
    };
  } catch {
    return null;
  }
}

const OPENCODE_GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";

function findOpenCodeBinary() {
  const binName = process.platform === "win32" ? "opencode.exe" : "opencode";
  const candidates = [
    process.env.OPENCODE_BIN,
    path.join(config.home, ".opencode", "bin", binName),
    path.join(config.home, ".local", "bin", binName),
    ...(process.platform === "win32" ? [] : ["/opt/homebrew/bin/opencode", "/usr/local/bin/opencode"]),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Try next location.
    }
  }
  return "opencode";
}

function budgetPercent(spent, limit) {
  if (!Number.isFinite(limit) || limit <= 0) return 100;
  return clampPercent(((Number(spent) || 0) / limit) * 100);
}

export function parseOpenCodeConsoleLimits(body, checkedAt = new Date().toISOString()) {
  const data = body?.data;
  if (!data || typeof data !== "object") return null;
  const windows = [];
  const go = data.go;
  if (go && typeof go === "object") {
    for (const [key, kind, label, mins] of [
      ["rolling", "session", "Go session", 300],
      ["weekly", "weekly", "Go weekly", 10080],
      ["monthly", "monthly", "Go monthly", undefined],
    ]) {
      const w = go[key];
      if (!w || typeof w !== "object") continue;
      const usedPercent = w.limited === true ? 100 : clampPercent(w.percent);
      const resetsAt = isoDate(w.resetsAt);
      windows.push({
        id: `go_${key}`,
        label,
        kind,
        usedPercent,
        ...(resetsAt ? { resetsAt } : {}),
        ...(mins !== undefined ? { windowDurationMins: mins } : {}),
      });
    }
  }
  const budgets = Array.isArray(data.budgets) ? data.budgets : [];
  for (const b of budgets) {
    if (!b || typeof b !== "object" || !b.id) continue;
    const scopeLabel = b.shared || b.scope === "combined" ? "Shared" : "Individual";
    const suffix = `on the ${scopeLabel.toLowerCase()} Console budget`;
    const models = Array.isArray(b.models) ? b.models : [];
    const resetsAt = isoDate(b.resetsAt);
    if (b.per === "model" && b.coverage === "models" && models.length > 0 && models.every((m) => m?.spent !== undefined)) {
      for (const m of models) {
        windows.push({
          id: `budget_${b.id}_${m.providerID}_${m.modelID}`,
          label: `${m.name} ${suffix}`,
          kind: "other",
          usedPercent: budgetPercent(m.spent ?? b.spent, b.limit),
          ...(resetsAt ? { resetsAt } : {}),
        });
      }
    } else {
      const target = b.coverage === "all" ? "all spend" : models.map((m) => m?.name).filter(Boolean).join(", ") || "selected models";
      const label = b.per === "model"
        ? `Most used model across ${target} ${suffix}`
        : b.coverage === "all"
          ? `${scopeLabel} Console budget for all spend`
          : `${target} ${suffix}`;
      windows.push({
        id: `budget_${b.id}`,
        label,
        kind: "other",
        usedPercent: budgetPercent(b.spent, b.limit),
        ...(resetsAt ? { resetsAt } : {}),
      });
    }
  }
  if (windows.length === 0) return null;
  let externalUsage = null;
  const ws = data.workspace;
  if (ws && typeof ws.usageURL === "string") {
    try {
      const parsed = new URL(ws.usageURL);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        externalUsage = { label: (typeof ws.name === "string" && ws.name.trim()) || String(ws.id ?? "OpenCode"), url: parsed.href };
      }
    } catch {
      // Ignore malformed workspace URL.
    }
  }
  return { checkedAt, windows, unavailable: null, externalUsage, source: "OpenCode live API" };
}

export function parseOpenCodeGoLimits(body, checkedAt = new Date().toISOString()) {
  const usage = body?.usage;
  if (!usage || typeof usage !== "object") return null;
  const windows = [];
  for (const [key, kind, label, mins] of [
    ["rolling", "session", "Go session", 300],
    ["weekly", "weekly", "Go weekly", 10080],
    ["monthly", "monthly", "Go monthly", undefined],
  ]) {
    const w = usage[key];
    if (!w || typeof w !== "object" || !Number.isFinite(w.percent)) continue;
    const resetsAt = isoDate(w.resetsAt);
    windows.push({
      id: `go_${key}`,
      label,
      kind,
      usedPercent: clampPercent(w.percent),
      ...(resetsAt ? { resetsAt } : {}),
      ...(mins !== undefined ? { windowDurationMins: mins } : {}),
    });
  }
  if (windows.length === 0) return null;
  return { checkedAt, windows, unavailable: null, externalUsage: null, source: "OpenCode Go API" };
}

async function readOpenCodeApiLimits() {
  try {
    const { stdout } = await execFileAsync(
      findOpenCodeBinary(),
      ["api", "GET", "/api/experimental/usage/limits"],
      { timeout: 6000, maxBuffer: 256 * 1024 },
    );
    const body = JSON.parse(stdout);
    return parseOpenCodeConsoleLimits(body, new Date().toISOString());
  } catch {
    return null;
  }
}

function readOpenCodeGoApiKeys() {
  const keys = [];
  if (fs.existsSync(config.opencodeDb)) {
    let db;
    try {
      db = new DatabaseSync(config.opencodeDb, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 100;");
      const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'credential'").get();
      if (hasTable) {
        for (const integrationId of ["opencode", "opencode-go"]) {
          const row = db
            .prepare(
              `SELECT value FROM credential
               WHERE integration_id = ? AND active IS NOT 0
               ORDER BY active DESC, time_created DESC, id DESC LIMIT 1`,
            )
            .get(integrationId);
          if (typeof row?.value !== "string") continue;
          try {
            const parsed = JSON.parse(row.value);
            if (parsed?.type !== "key" || typeof parsed.key !== "string") continue;
            const server = parsed.metadata?.server;
            if (typeof server === "string") {
              const url = new URL(server);
              if (`${url.origin}${url.pathname.replace(/\/+$/, "")}` !== "https://opencode.ai/console") continue;
            }
            const trimmed = parsed.key.trim();
            if (trimmed) keys.push(trimmed);
          } catch {
            // Skip malformed credential entry.
          }
        }
      }
    } catch {
      // Ignore unreadable OpenCode DB.
    } finally {
      db?.close();
    }
  }
  const auth = readJson(path.join(config.opencodeData, "auth.json"), null);
  const authKey = auth?.["opencode-go"]?.type === "api" && typeof auth["opencode-go"].key === "string"
    ? auth["opencode-go"].key.trim()
    : "";
  const envKey = typeof process.env.OPENCODE_API_KEY === "string" ? process.env.OPENCODE_API_KEY.trim() : "";
  if (authKey) keys.push(authKey);
  else if (envKey) keys.push(envKey);
  return [...new Set(keys)];
}

async function readOpenCodeGoKeyLimits() {
  const keys = readOpenCodeGoApiKeys();
  if (keys.length === 0) return null;
  for (const key of keys) {
    try {
      const response = await fetchJson(OPENCODE_GO_USAGE_URL, { Authorization: `Bearer ${key}` });
      if (response.status === 401 || response.status === 403) continue;
      if (!response.ok) return null;
      return parseOpenCodeGoLimits(response.body, new Date().toISOString());
    } catch {
      return null;
    }
  }
  return null;
}

async function readOpenCodeLiveLimits(account = null, settings = {}) {
  // External OpenCode servers own their credentials; never read the host's account for them.
  const serverUrl = account?.instanceId
    ? settings?.providerInstances?.[account.instanceId]?.config?.serverUrl
    : null;
  if (typeof serverUrl === "string" && serverUrl.trim()) return null;

  const live = (await readOpenCodeApiLimits()) ?? (await readOpenCodeGoKeyLimits());
  if (!live?.windows?.length) return null;
  if (account) {
    return {
      ...account,
      ...live,
      externalUsage: live.externalUsage ?? account.externalUsage ?? null,
    };
  }
  return {
    id: "standalone:opencode",
    provider: "opencode",
    label: "OpenCode",
    instanceId: null,
    ...live,
  };
}

const lastGoodFile = () => path.join(config.stateDir, "last-good-limits.json");

function saveLastGood(store) {
  try {
    fs.mkdirSync(config.stateDir, { recursive: true });
    const temporary = `${lastGoodFile()}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(store));
    fs.renameSync(temporary, lastGoodFile());
  } catch {
    // Losing the fallback only costs the stale view; the live reading is still returned.
  }
}

// Live readers and provider caches can fail temporarily when a token lapses, so a failed read
// falls back to the last good one. Windows that have reset since are dropped: their figures
// describe a period that is over.
function withLastGood(results) {
  const store = readJson(lastGoodFile(), {}) ?? {};
  const now = Date.now();
  let changed = false;
  const value = results.map((result) => {
    if (result.windows?.length) {
      if (JSON.stringify(store[result.id]) !== JSON.stringify(result)) {
        store[result.id] = result;
        changed = true;
      }
      return result;
    }
    const saved = store[result.id];
    if (!saved) return result;
    const windows = saved.windows.filter((window) => !window.resetsAt || Date.parse(window.resetsAt) > now);
    if (windows.length === 0) return result;
    return { ...saved, windows, unavailable: null, stale: { reason: result.unavailable?.message ?? "Live reading failed." } };
  });
  if (changed) saveLastGood(store);
  return value;
}

let customCache = null;
let refreshing = null;
let forcedInFlight = null;
let fetchGeneration = 0;

export function knownLimitAccountIds() {
  const ids = new Set([
    "zai-live",
    "kimi-live",
    "standalone:claude",
    "standalone:codex",
    "standalone:antigravity",
    "standalone:opencode",
  ]);
  for (const account of readT3Limits()) ids.add(account.id);
  return ids;
}

const isWindowExhausted = (window) =>
  Number.isFinite(window?.usedPercent) && Math.max(0, Math.round(100 - window.usedPercent)) === 0;

function isWeeklyExhausted(account) {
  const weekly = (account.windows ?? []).filter((window) => window.kind === "weekly");
  if (weekly.length === 0) return false;
  const overall = weekly.filter((window) => window.id === "seven_day" || /^weekly$/i.test(String(window.label ?? "").trim()));
  if (overall.length > 0) return overall.some(isWindowExhausted);
  return weekly.every(isWindowExhausted);
}

// Earliest upcoming reset for the account's primary quota cycle (weekly/monthly when present,
// otherwise any window). Untouched accounts with no reset timer sort last (Infinity).
export function limitResetAtMs(account, now = Date.now()) {
  const windows = account.windows ?? [];
  const validReset = (window) => {
    if (!window.resetsAt) return null;
    const ms = Date.parse(window.resetsAt);
    return Number.isFinite(ms) && ms > now ? ms : null;
  };
  const cycleWindows = windows.filter((window) => window.kind === "weekly" || window.kind === "monthly");
  const pool = cycleWindows.length > 0 ? cycleWindows : windows;
  const activePool = pool.filter((window) => !isWindowExhausted(window));
  const candidates = (activePool.length > 0 ? activePool : pool)
    .map(validReset)
    .filter((ms) => ms !== null);
  return candidates.length > 0 ? Math.min(...candidates) : Infinity;
}

// Keep three tiers:
// 0: accounts with active limit windows (not weekly-exhausted) on top, ordered by soonest reset asc
// 1: accounts without reported limit windows in the middle, alphabetical
// 2: accounts whose weekly limit is exhausted on the bottom, alphabetical
export function limitSortGroup(account) {
  if (isWeeklyExhausted(account)) return 2;
  if ((account.windows?.length ?? 0) > 0) return 0;
  return 1;
}

export function compareLimitAccounts(a, b, now = Date.now()) {
  const groupA = limitSortGroup(a);
  const groupB = limitSortGroup(b);
  if (groupA !== groupB) return groupA - groupB;
  if (groupA === 0) {
    const resetA = limitResetAtMs(a, now);
    const resetB = limitResetAtMs(b, now);
    if (resetA !== resetB) return resetA - resetB;
  }
  return String(a.label ?? "").localeCompare(String(b.label ?? ""));
}

function mergeLimits(custom, settings) {
  const fallbacks = custom.antigravityFallbacks ?? new Map();
  const openCodeLive = custom.openCodeLive ?? null;
  const t3Accounts = readT3Limits().map((account) => {
    if (account.provider === "opencode" && openCodeLive?.windows?.length) {
      const liveMs = Date.parse(openCodeLive.checkedAt ?? "");
      const cachedMs = Date.parse(account.checkedAt ?? "");
      if (!account.windows?.length || !Number.isFinite(cachedMs) || (Number.isFinite(liveMs) && liveMs >= cachedMs)) {
        return {
          ...account,
          ...openCodeLive,
          id: account.id,
          label: account.label,
          instanceId: account.instanceId,
          driver: account.driver,
          externalUsage: openCodeLive.externalUsage ?? account.externalUsage ?? null,
        };
      }
    }
    if (account.windows?.length) return account;
    return fallbacks.get(account.id) ?? account;
  });
  const t3Providers = new Set(t3Accounts.map((a) => a.provider));
  const extra = [...custom.accounts];
  if (!t3Providers.has("opencode") && openCodeLive?.windows?.length) {
    extra.push({ ...openCodeLive, id: "standalone:opencode", instanceId: null });
  }
  if (!t3Providers.has("codex")) {
    const standaloneCodex = readStandaloneCodexLimits();
    if (standaloneCodex) extra.push(standaloneCodex);
  }
  const now = Date.now();
  const merged = withLastGood([...t3Accounts, ...extra]).sort((a, b) => compareLimitAccounts(a, b, now));
  return attachRenewals(merged, settings, readT3ProviderSecret);
}

function needsAntigravityFallback(custom) {
  if (!config.liveLimits) return false;
  const fallbacks = custom?.antigravityFallbacks;
  return readT3Limits().some(
    (account) => account.provider === "antigravity" && !account.windows?.length && !fallbacks?.has(account.id),
  );
}

// Usage requests must not wait on quota APIs (each can take up to 10s): serve the last reading
// and refresh it in the background once it is a minute old. Only an explicit refresh waits.
// Local T3 provider caches are always read fresh from disk.
export async function readLimits(settings, force = false) {
  if (!force && customCache) {
    if ((Date.now() - customCache.time >= 60000 || needsAntigravityFallback(customCache.value)) && !refreshing) {
      refreshing = fetchCustomLimits(settings).catch(() => null).finally(() => { refreshing = null; });
    }
    return mergeLimits(customCache.value, settings);
  }
  if (!force) {
    refreshing ??= fetchCustomLimits(settings).finally(() => { refreshing = null; });
    const custom = await refreshing;
    return mergeLimits(custom ?? customCache?.value ?? await fetchCustomLimits(settings), settings);
  }
  forcedInFlight ??= fetchCustomLimits(settings).finally(() => { forcedInFlight = null; });
  return mergeLimits(await forcedInFlight, settings);
}

async function fetchCustomLimits(settings) {
  // A slow background refresh must not replace a newer forced one that finished first.
  const generation = ++fetchGeneration;
  const t3Accounts = readT3Limits();
  const t3Providers = new Set(t3Accounts.map((a) => a.provider));
  const hasT3 = t3Accounts.length > 0 || fs.existsSync(config.t3Userdata);
  const missingAntigravity = config.liveLimits
    ? t3Accounts.filter((account) => account.provider === "antigravity" && !account.windows?.length)
    : [];
  const t3OpenCode = t3Accounts.find((account) => account.provider === "opencode") ?? null;
  const needStandaloneClaude = config.liveLimits && !t3Providers.has("claude");
  const needStandaloneAntigravity = config.liveLimits && !t3Providers.has("antigravity");

  let value;
  if (config.liveLimits) {
    const [zai, kimi, openCodeLive, standaloneClaude, standaloneAntigravity, ...antigravityResults] = await Promise.all([
      readZaiLimits(settings),
      readKimiLimits(settings),
      readOpenCodeLiveLimits(t3OpenCode, settings),
      needStandaloneClaude ? readStandaloneClaudeLimits() : Promise.resolve(null),
      needStandaloneAntigravity
        ? readAntigravityFallbackAccount(
            { id: "standalone:antigravity", provider: "antigravity", label: "Antigravity", instanceId: null },
            settings,
          )
        : Promise.resolve(null),
      ...missingAntigravity.map((account) => readAntigravityFallbackAccount(account, settings)),
    ]);
    const antigravityFallbacks = new Map();
    missingAntigravity.forEach((account, index) => {
      antigravityFallbacks.set(account.id, antigravityResults[index] ?? null);
    });
    const accounts = [];
    // Always include Z.ai and Kimi when T3 is installed or when they returned live data / configured errors;
    // on standalone non-T3 machines, skip unconfigured providers so users only see harnesses they use.
    if (hasT3 || zai.windows?.length > 0 || zai.unavailable?.reason !== "unsupported") accounts.push(zai);
    if (hasT3 || kimi.windows?.length > 0 || fs.existsSync(config.kimiHome)) accounts.push(kimi);
    if (standaloneClaude) accounts.push(standaloneClaude);
    if (standaloneAntigravity) accounts.push(standaloneAntigravity);
    value = { accounts, antigravityFallbacks, openCodeLive };
  } else {
    value = {
      accounts: [
        { id: "zai-live", provider: "zai", label: "Z.ai / GLM", ...unavailable("Live limit lookup is disabled.", "unsupported"), source: "Z.ai quota API" },
        { id: "kimi-live", provider: "kimi", label: "Kimi Code", ...unavailable("Live limit lookup is disabled.", "unsupported"), source: "Kimi managed API" },
      ],
      antigravityFallbacks: new Map(),
      openCodeLive: null,
    };
  }
  if (generation === fetchGeneration || !customCache) customCache = { time: Date.now(), value };
  return value;
}
