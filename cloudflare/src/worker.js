// Self-hosted Cloudflare Worker + D1 backend for T3 Code Usage Dashboard.
// Zero external dependencies — uses Web Crypto API, D1, and Workers Static Assets.

const encoder = new TextEncoder();
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 10;
const MAX_SYNC_BYTES = 2 * 1024 * 1024;
const MAX_JSON_BYTES = 32 * 1024;

const VALID_SCOPES = new Set(["sync", "limits:read", "usage:read"]);
const VALID_CADENCES = new Set(["monthly", "quarterly", "annual", "none"]);
const CADENCE_MONTHS = { monthly: 1, quarterly: 3, annual: 12, none: 0 };
const YMD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ACCOUNT_ID_PATTERN = /^[\w:.-]{1,128}$/;
const MACHINE_ID_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;
const TOKEN_PREFIXES = { sync: "ud_sync_", "limits:read": "ud_lim_", "usage:read": "ud_use_" };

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

function securityHeaders(isHttps, isApi = true) {
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };
  if (isHttps) headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  if (isApi) {
    headers["Cache-Control"] = "no-store";
  } else {
    headers["Content-Security-Policy"] =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
  }
  return headers;
}

function jsonResponse(request, status, body, extraHeaders = {}) {
  const isHttps = new URL(request.url).protocol === "https:";
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...securityHeaders(isHttps, true),
      ...extraHeaders,
    },
  });
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function randomBase64Url(byteLength = 32) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(value)));
  return bytesToHex(new Uint8Array(digest));
}

function timingSafeEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function hashPassphrase(passphrase, iterations = 100000) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256);
  return `pbkdf2_sha256$${iterations}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(bits))}`;
}

export async function verifyPassphrase(passphrase, encoded) {
  if (typeof passphrase !== "string" || typeof encoded !== "string") return false;
  const parts = encoded.trim().split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iterations = Number(parts[1]);
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!Number.isInteger(iterations) || iterations < 10000 || iterations > 100000 || !salt || !expected) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, expected.length * 8);
  return timingSafeEqual(new Uint8Array(bits), expected);
}

function parseCookies(header) {
  const cookies = Object.create(null);
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    cookies[key] = val;
  }
  return cookies;
}

function sessionCookieName(isHttps) {
  return isHttps ? "__Host-usage_session" : "usage_session";
}

function makeSessionCookie(token, isHttps, maxAgeSeconds) {
  const parts = [
    `${sessionCookieName(isHttps)}=${token}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

function checkCsrf(request, url) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return false;
  return true;
}

async function readJsonBody(request, maxBytes = MAX_JSON_BYTES) {
  const contentType = String(request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (contentType && contentType !== "application/json") {
    return { error: "Content-Type must be application/json.", status: 415 };
  }
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { error: "Request body too large.", status: 413 };
  }
  const text = await request.text();
  if (encoder.encode(text).byteLength > maxBytes) {
    return { error: "Request body too large.", status: 413 };
  }
  try {
    const parsed = JSON.parse(text || "{}");
    return { body: parsed, rawText: text };
  } catch {
    return { error: "Invalid JSON body.", status: 400 };
  }
}

async function getOwnerPassphraseHash(env) {
  if (typeof env.OWNER_PASSPHRASE_HASH === "string" && env.OWNER_PASSPHRASE_HASH.trim()) {
    return env.OWNER_PASSPHRASE_HASH.trim();
  }
  const row = await env.DB.prepare("SELECT value FROM owner_config WHERE key = 'passphrase_hash'").first();
  return row?.value ?? null;
}

async function authenticateRequest(request, env) {
  const authHeader = request.headers.get("authorization") ?? "";
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (!token || token.length > 256) return null;
    const hash = await sha256Hex(token);
    if (typeof env.SYNC_TOKEN_HASH === "string" && env.SYNC_TOKEN_HASH.trim()) {
      const expected = hexToBytes(env.SYNC_TOKEN_HASH.trim());
      const actual = hexToBytes(hash);
      if (expected && actual && timingSafeEqual(actual, expected)) {
        return { type: "token", id: "env-sync", name: "Environment sync token", scope: "sync" };
      }
    }
    const row = await env.DB.prepare(
      "SELECT id, name, scope FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL",
    ).bind(hash).first();
    if (!row) return null;
    const nowIso = new Date().toISOString();
    await env.DB.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").bind(nowIso, row.id).run();
    return { type: "token", id: row.id, name: row.name, scope: row.scope };
  }

  const isHttps = new URL(request.url).protocol === "https:";
  const cookies = parseCookies(request.headers.get("cookie"));
  const sessionToken = cookies[sessionCookieName(isHttps)];
  if (!sessionToken || sessionToken.length > 256) return null;
  const hash = await sha256Hex(sessionToken);
  const nowIso = new Date().toISOString();
  const row = await env.DB.prepare(
    "SELECT token_hash, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?",
  ).bind(hash, nowIso).first();
  if (!row) return null;
  return { type: "owner", scope: "owner", sessionHash: row.token_hash };
}

function hasScope(auth, allowed) {
  if (!auth) return false;
  if (auth.type === "owner") return allowed.includes("owner");
  return allowed.includes(auth.scope);
}

async function checkLoginRateLimit(request, env) {
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  const ipHash = await sha256Hex(`login:${ip}`);
  const now = Date.now();
  const row = await env.DB.prepare("SELECT window_start_ms, count FROM login_attempts WHERE ip_hash = ?").bind(ipHash).first();
  if (row && now - row.window_start_ms < LOGIN_WINDOW_MS && row.count >= MAX_LOGIN_ATTEMPTS) {
    const retryAfter = Math.max(1, Math.ceil((row.window_start_ms + LOGIN_WINDOW_MS - now) / 1000));
    return { limited: true, retryAfter, ipHash };
  }
  return { limited: false, ipHash };
}

async function recordLoginFailure(env, ipHash) {
  const now = Date.now();
  const row = await env.DB.prepare("SELECT window_start_ms, count FROM login_attempts WHERE ip_hash = ?").bind(ipHash).first();
  if (!row || now - row.window_start_ms >= LOGIN_WINDOW_MS) {
    await env.DB.prepare(
      "INSERT INTO login_attempts (ip_hash, window_start_ms, count) VALUES (?, ?, 1) ON CONFLICT(ip_hash) DO UPDATE SET window_start_ms = excluded.window_start_ms, count = 1",
    ).bind(ipHash, now).run();
  } else {
    await env.DB.prepare("UPDATE login_attempts SET count = count + 1 WHERE ip_hash = ?").bind(ipHash).run();
  }
}

/* ---------- Renewal & Limit Merging / Sorting (mirrors local src/limits.js & src/renewals.js) ---------- */

function parseYmd(value) {
  if (typeof value !== "string") return null;
  const match = YMD_PATTERN.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return { year, month, day };
}

function formatYmd(year, month, day) {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addMonthsClamped(year, monthIndex, day, deltaMonths) {
  const total = monthIndex + deltaMonths;
  const nextYear = year + Math.floor(total / 12);
  const nextMonthIndex = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(nextYear, nextMonthIndex + 1, 0)).getUTCDate();
  return { year: nextYear, monthIndex: nextMonthIndex, day: Math.min(day, lastDay) };
}

function nextCalendarDate(anchorYmd, cadence, now = new Date()) {
  const parsed = parseYmd(anchorYmd);
  if (!parsed) return null;
  const step = CADENCE_MONTHS[cadence] ?? 0;
  const today = formatYmd(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate());
  if (step <= 0 || anchorYmd >= today) return anchorYmd;
  const monthsDiff = (now.getUTCFullYear() - parsed.year) * 12 + (now.getUTCMonth() + 1 - parsed.month);
  let k = Math.max(1, Math.floor(monthsDiff / step));
  while (true) {
    const next = addMonthsClamped(parsed.year, parsed.month - 1, parsed.day, k * step);
    const ymd = formatYmd(next.year, next.monthIndex + 1, next.day);
    if (ymd >= today) return ymd;
    k += 1;
  }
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

function limitResetAtMs(account, now = Date.now()) {
  const windows = account.windows ?? [];
  const validReset = (window) => {
    if (!window.resetsAt) return null;
    const ms = Date.parse(window.resetsAt);
    return Number.isFinite(ms) && ms > now ? ms : null;
  };
  const cycleWindows = windows.filter((window) => window.kind === "weekly" || window.kind === "monthly");
  const pool = cycleWindows.length > 0 ? cycleWindows : windows;
  const activePool = pool.filter((window) => !isWindowExhausted(window));
  const candidates = (activePool.length > 0 ? activePool : pool).map(validReset).filter((ms) => ms !== null);
  return candidates.length > 0 ? Math.min(...candidates) : Infinity;
}

function limitSortGroup(account) {
  if (isWeeklyExhausted(account)) return 2;
  if ((account.windows?.length ?? 0) > 0) return 0;
  return 1;
}

function compareLimitAccounts(a, b, now = Date.now()) {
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

function normalizeAccountLabel(provider, label) {
  const raw = String(label ?? "").trim().toLowerCase().replace(/[\s_-]+/g, " ");
  if (!raw) return "";
  if (provider === "claude" && (raw === "claude code" || raw === "claude")) return "claude";
  if (provider === "codex" && (raw === "openai codex" || raw === "codex")) return "codex";
  return raw;
}

function preferLimitCandidate(existing, candidate) {
  const existingHasWindows = (existing.windows?.length ?? 0) > 0;
  const candidateHasWindows = (candidate.windows?.length ?? 0) > 0;
  if (candidateHasWindows !== existingHasWindows) return candidateHasWindows;
  const existingStale = Boolean(existing.stale);
  const candidateStale = Boolean(candidate.stale);
  if (candidateStale !== existingStale) return !candidateStale;
  const existingAt = Date.parse(existing.checkedAt ?? "") || 0;
  const candidateAt = Date.parse(candidate.checkedAt ?? "") || 0;
  return candidateAt > existingAt;
}

function pickCanonicalLimitId(aliasIds, overrides) {
  const sorted = [...aliasIds].sort((a, b) => {
    const aStandalone = a.startsWith("standalone:") ? 1 : 0;
    const bStandalone = b.startsWith("standalone:") ? 1 : 0;
    if (aStandalone !== bStandalone) return aStandalone - bStandalone;
    return a.localeCompare(b);
  });
  for (const id of sorted) {
    const override = overrides.get(id);
    if (override && parseYmd(override.date)) return { id, override };
  }
  return { id: sorted[0], override: null };
}

async function readMergedLimits(env, machineFilter = null) {
  const query = machineFilter
    ? env.DB.prepare(
        "SELECT s.machine_id, m.label AS machine_label, s.payload_json, s.updated_at FROM snapshots s JOIN machines m ON m.id = s.machine_id WHERE s.kind = 'limits' AND s.machine_id = ?",
      ).bind(machineFilter)
    : env.DB.prepare(
        "SELECT s.machine_id, m.label AS machine_label, s.payload_json, s.updated_at FROM snapshots s JOIN machines m ON m.id = s.machine_id WHERE s.kind = 'limits'",
      );
  const [{ results: rows }, { results: overrideRows }] = await Promise.all([
    query.all(),
    env.DB.prepare("SELECT account_id, date, cadence FROM renewal_overrides").all(),
  ]);

  const overrides = new Map(overrideRows.map((r) => [r.account_id, r]));
  const entries = [];
  const byId = new Map();
  const byLabelKey = new Map();
  let latestSyncAt = null;

  for (const row of rows) {
    if (!latestSyncAt || row.updated_at > latestSyncAt) latestSyncAt = row.updated_at;
    let payload;
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      continue;
    }
    const list = Array.isArray(payload) ? payload : Array.isArray(payload?.limits) ? payload.limits : [];
    for (const account of list) {
      if (!account || typeof account.id !== "string") continue;
      const candidate = { ...account, machineId: row.machine_id, machineLabel: row.machine_label };
      const normalized = normalizeAccountLabel(account.provider, account.label);
      const labelKey = normalized ? `${account.provider ?? ""}\0${normalized}` : "";

      let entry = byId.get(account.id);
      if (!entry && labelKey) {
        const sameLabel = byLabelKey.get(labelKey) ?? [];
        // Merge across different machines that assigned different T3 instance IDs to the same account,
        // while keeping two distinct accounts on the same machine separate even if they share a label.
        entry = sameLabel.find((item) => !item.machineIds.has(row.machine_id)) ?? null;
      }

      if (!entry) {
        entry = {
          account: candidate,
          aliasIds: new Set([account.id]),
          machineIds: new Set([row.machine_id]),
        };
        entries.push(entry);
        byId.set(account.id, entry);
        if (labelKey) {
          const bucket = byLabelKey.get(labelKey) ?? [];
          bucket.push(entry);
          byLabelKey.set(labelKey, bucket);
        }
        continue;
      }

      entry.aliasIds.add(account.id);
      entry.machineIds.add(row.machine_id);
      byId.set(account.id, entry);
      if (labelKey) {
        const bucket = byLabelKey.get(labelKey) ?? [];
        if (!bucket.includes(entry)) bucket.push(entry);
        byLabelKey.set(labelKey, bucket);
      }

      const takeCandidate = preferLimitCandidate(entry.account, candidate);
      const winner = takeCandidate ? candidate : entry.account;
      const loser = takeCandidate ? entry.account : candidate;
      entry.account = {
        ...winner,
        renewal: winner.renewal ?? loser.renewal,
        externalUsage: winner.externalUsage ?? loser.externalUsage,
      };
    }
  }

  const now = new Date();
  const nowMs = now.getTime();
  const accounts = entries.map((entry) => {
    const { id: canonicalId, override } = pickCanonicalLimitId(entry.aliasIds, overrides);
    const account = canonicalId ? { ...entry.account, id: canonicalId } : entry.account;
    if (!override) return account;
    const cadence = VALID_CADENCES.has(override.cadence) ? override.cadence : "monthly";
    const date = nextCalendarDate(override.date, cadence, now);
    return {
      ...account,
      renewal: {
        date,
        anchorDate: override.date,
        cadence,
        source: "manual",
        estimated: false,
        hasOverride: true,
        basis: cadence === "none" ? "Manual end date (won't auto-roll)" : `Manual (${cadence})`,
      },
    };
  });
  accounts.sort((a, b) => compareLimitAccounts(a, b, nowMs));
  return { limits: accounts, latestSyncAt };
}

function emptyUsagePayload(days, limits, latestSyncAt) {
  const untilMs = Date.now();
  const sinceMs = untilMs - days * 86400000;
  return {
    summary: {
      totals: { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      totalTokens: 0,
      costUsd: 0,
      cacheSavingsUsd: 0,
      categoryCostUsd: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      records: 0,
      sessions: 0,
      unpricedTokens: 0,
      costSource: "priced",
    },
    providers: [],
    models: [],
    trend: [],
    accountTrend: [],
    modelTrend: [],
    limits,
    sources: [
      {
        id: "cloudflare-sync",
        label: "Cloudflare sync",
        status: "missing",
        message: "No usage snapshot synced yet. Run the local sync client (node src/sync.js push) to populate this dashboard.",
        updatedAt: latestSyncAt,
      },
    ],
    meta: {
      readAt: new Date().toISOString(),
      sinceMs,
      untilMs,
      timeZone: "UTC",
      pricingFetchedAt: null,
      liveLimits: true,
      recordsScanned: 0,
      mode: "cloudflare",
      syncedAt: latestSyncAt,
    },
  };
}

function pickPeriodDays(url) {
  const explicit = Number(url.searchParams.get("days"));
  if ([1, 7, 30, 90].includes(explicit)) return explicit;
  const since = Number(url.searchParams.get("since"));
  const until = Number(url.searchParams.get("until"));
  if (Number.isFinite(since) && Number.isFinite(until) && until > since) {
    const days = (until - since) / 86400000;
    if (days <= 2) return 1;
    if (days <= 14) return 7;
    if (days <= 50) return 30;
    return 90;
  }
  return 7;
}

function addAggregateInto(target, item) {
  if (!item) return;
  const t = item.totals ?? {};
  target.totals.uncachedInputTokens += Number(t.uncachedInputTokens) || 0;
  target.totals.cachedInputTokens += Number(t.cachedInputTokens) || 0;
  target.totals.cacheCreationTokens += Number(t.cacheCreationTokens) || 0;
  target.totals.outputTokens += Number(t.outputTokens) || 0;
  target.totals.reasoningTokens += Number(t.reasoningTokens) || 0;
  target.totalTokens += Number(item.totalTokens) || 0;
  target.costUsd += Number(item.costUsd) || 0;
  target.cacheSavingsUsd += Number(item.cacheSavingsUsd) || 0;
  const c = item.categoryCostUsd ?? {};
  target.categoryCostUsd.input += Number(c.input) || 0;
  target.categoryCostUsd.cacheRead += Number(c.cacheRead) || 0;
  target.categoryCostUsd.cacheWrite += Number(c.cacheWrite) || 0;
  target.categoryCostUsd.output += Number(c.output) || 0;
  target.records += Number(item.records) || 0;
  target.sessions += Number(item.sessions) || 0;
  target.unpricedTokens += Number(item.unpricedTokens) || 0;
  if (target.totalTokens > 0 && target.unpricedTokens >= target.totalTokens) target.costSource = "unpriced";
  else if (target.unpricedTokens > 0) target.costSource = "partial";
  else target.costSource = "priced";
}

function blankAggregate() {
  return {
    totals: { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    totalTokens: 0,
    costUsd: 0,
    cacheSavingsUsd: 0,
    categoryCostUsd: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    records: 0,
    sessions: 0,
    unpricedTokens: 0,
    costSource: "priced",
  };
}

function mergeUsageSnapshots(snapshots, days, limits, latestSyncAt) {
  if (snapshots.length === 0) return emptyUsagePayload(days, limits, latestSyncAt);
  if (snapshots.length === 1) {
    const only = snapshots[0];
    return {
      ...only.payload,
      limits,
      meta: {
        ...only.payload.meta,
        mode: "cloudflare",
        syncedAt: only.updatedAt,
        machines: [only.machineLabel],
      },
    };
  }
  const summary = blankAggregate();
  const providers = new Map();
  const accountsByProvider = new Map();
  const usageLabelIndex = new Map();
  const models = new Map();
  const trend = new Map();
  const accountTrend = new Map();
  const modelTrend = new Map();
  const sources = [];
  let minSince = Infinity;
  let maxUntil = 0;
  let pricingFetchedAt = null;
  let recordsScanned = 0;
  let newestSyncAt = latestSyncAt;

  for (const snap of snapshots) {
    const p = snap.payload;
    const machineKey = snap.machineId ?? snap.machineLabel ?? "";
    const remapAccountId = new Map();
    if (!newestSyncAt || snap.updatedAt > newestSyncAt) newestSyncAt = snap.updatedAt;
    addAggregateInto(summary, p.summary);
    if (Number.isFinite(p.meta?.sinceMs)) minSince = Math.min(minSince, p.meta.sinceMs);
    if (Number.isFinite(p.meta?.untilMs)) maxUntil = Math.max(maxUntil, p.meta.untilMs);
    if (p.meta?.pricingFetchedAt && (!pricingFetchedAt || p.meta.pricingFetchedAt > pricingFetchedAt)) {
      pricingFetchedAt = p.meta.pricingFetchedAt;
    }
    recordsScanned += Number(p.meta?.recordsScanned) || 0;
    for (const src of p.sources ?? []) {
      sources.push({ ...src, label: `${snap.machineLabel} · ${src.label}` });
    }
    for (const row of p.providers ?? []) {
      if (!providers.has(row.provider)) {
        providers.set(row.provider, { provider: row.provider, multiAccount: Boolean(row.multiAccount), ...blankAggregate() });
      }
      const target = providers.get(row.provider);
      target.multiAccount = target.multiAccount || Boolean(row.multiAccount);
      addAggregateInto(target, row);
      for (const acc of row.accounts ?? []) {
        let accMap = accountsByProvider.get(row.provider);
        if (!accMap) {
          accMap = new Map();
          accountsByProvider.set(row.provider, accMap);
        }
        const normalized = acc.id === "__other" ? "" : normalizeAccountLabel(row.provider, acc.label);
        const labelKey = normalized ? `${row.provider}\0${normalized}` : "";
        let canonicalId = acc.id;
        if (!accMap.has(canonicalId) && labelKey) {
          const candidates = usageLabelIndex.get(labelKey) ?? [];
          const match = candidates.find((item) => !item.machineIds.has(machineKey));
          if (match) {
            canonicalId = match.id;
            match.machineIds.add(machineKey);
          }
        }
        if (!accMap.has(canonicalId)) {
          accMap.set(canonicalId, { id: canonicalId, label: acc.label, provider: row.provider, ...blankAggregate() });
          if (labelKey) {
            const bucket = usageLabelIndex.get(labelKey) ?? [];
            bucket.push({ id: canonicalId, machineIds: new Set([machineKey]) });
            usageLabelIndex.set(labelKey, bucket);
          }
        } else if (labelKey) {
          const bucket = usageLabelIndex.get(labelKey) ?? [];
          const existingIdx = bucket.find((item) => item.id === canonicalId);
          if (existingIdx) existingIdx.machineIds.add(machineKey);
        }
        remapAccountId.set(`${row.provider}\0${acc.id}`, canonicalId);
        addAggregateInto(accMap.get(canonicalId), acc);
      }
    }
    for (const model of p.models ?? []) {
      const key = `${model.provider}\0${model.model}`;
      if (!models.has(key)) models.set(key, { provider: model.provider, model: model.model, ...blankAggregate() });
      addAggregateInto(models.get(key), model);
    }
    for (const pt of p.trend ?? []) {
      const key = `${pt.bucket}\0${pt.provider}`;
      const existing = trend.get(key) ?? { bucket: pt.bucket, provider: pt.provider, tokens: 0, costUsd: 0 };
      existing.tokens += Number(pt.tokens) || 0;
      existing.costUsd += Number(pt.costUsd) || 0;
      trend.set(key, existing);
    }
    for (const pt of p.accountTrend ?? []) {
      const mappedAccountId = remapAccountId.get(`${pt.provider}\0${pt.accountId}`) ?? pt.accountId;
      const key = `${pt.bucket}\0${pt.provider}\0${mappedAccountId}`;
      const existing = accountTrend.get(key) ?? {
        bucket: pt.bucket,
        provider: pt.provider,
        accountId: mappedAccountId,
        tokens: 0,
        costUsd: 0,
      };
      existing.tokens += Number(pt.tokens) || 0;
      existing.costUsd += Number(pt.costUsd) || 0;
      accountTrend.set(key, existing);
    }
    for (const pt of p.modelTrend ?? []) {
      const key = `${pt.bucket}\0${pt.provider}\0${pt.model}`;
      const existing = modelTrend.get(key) ?? {
        bucket: pt.bucket,
        provider: pt.provider,
        model: pt.model,
        tokens: 0,
        costUsd: 0,
      };
      existing.tokens += Number(pt.tokens) || 0;
      existing.costUsd += Number(pt.costUsd) || 0;
      modelTrend.set(key, existing);
    }
  }

  const finalizedProviders = [...providers.values()]
    .map((entry) => {
      const accMap = accountsByProvider.get(entry.provider);
      const accounts = accMap ? [...accMap.values()].sort((a, b) => b.totalTokens - a.totalTokens) : [];
      return { ...entry, accounts: entry.multiAccount ? accounts : [] };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const nowMs = Date.now();
  return {
    summary,
    providers: finalizedProviders,
    models: [...models.values()].sort((a, b) => b.totalTokens - a.totalTokens),
    trend: [...trend.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)),
    accountTrend: [...accountTrend.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)),
    modelTrend: [...modelTrend.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)),
    limits,
    sources,
    meta: {
      readAt: new Date().toISOString(),
      sinceMs: Number.isFinite(minSince) ? minSince : nowMs - days * 86400000,
      untilMs: maxUntil > 0 ? maxUntil : nowMs,
      timeZone: snapshots[0]?.payload?.meta?.timeZone ?? "UTC",
      pricingFetchedAt,
      liveLimits: true,
      recordsScanned,
      mode: "cloudflare",
      syncedAt: newestSyncAt,
      machines: snapshots.map((s) => s.machineLabel),
    },
  };
}

const SKILL_STATUSES = new Set(["installed", "different", "missing"]);

function cleanSkillAccounts(value) {
  if (!Array.isArray(value)) return null;
  const text = (v, max) => String(v ?? "").slice(0, max);
  return value
    .filter((a) => a && typeof a === "object" && SKILL_STATUSES.has(a.status))
    .slice(0, 100)
    .map((a) => ({
      id: text(a.id, 128),
      provider: text(a.provider, 40),
      label: text(a.label, 80),
      status: a.status,
      ...(a.removed === true ? { removed: true } : {}),
      ...(a.typed === true ? { typed: true } : {}),
      ...(a.unconfirmed === true ? { unconfirmed: true } : {}),
    }));
}

function containsSecretLeak(rawText) {
  return SECRET_LEAK_PATTERNS.some((pattern) => pattern.test(rawText));
}

/* ---------- Route Handlers ---------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isHttps = url.protocol === "https:";
    const method = request.method.toUpperCase();

    if (url.pathname === "/api/health" && method === "GET") {
      return jsonResponse(request, 200, { ok: true, mode: "cloudflare" });
    }

    if (url.pathname === "/api/auth/status" && method === "GET") {
      const [passHash, auth, machines] = await Promise.all([
        getOwnerPassphraseHash(env),
        authenticateRequest(request, env),
        env.DB.prepare("SELECT COUNT(*) AS count, MAX(last_sync_at) AS last_sync_at FROM machines").first(),
      ]);
      const authenticated = auth?.type === "owner";
      return jsonResponse(request, 200, {
        mode: "cloudflare",
        configured: Boolean(passHash),
        authenticated,
        ...(authenticated
          ? { machineCount: Number(machines?.count ?? 0), lastSyncAt: machines?.last_sync_at ?? null }
          : {}),
      });
    }

    if (url.pathname === "/api/auth/whoami" && method === "GET") {
      const auth = await authenticateRequest(request, env);
      if (!auth) return jsonResponse(request, 401, { error: "Authentication required." });
      const machines = await env.DB.prepare("SELECT COUNT(*) AS count, MAX(last_sync_at) AS last_sync_at FROM machines").first();
      return jsonResponse(request, 200, {
        mode: "cloudflare",
        type: auth.type,
        scope: auth.scope,
        name: auth.name ?? "Owner",
        machineCount: Number(machines?.count ?? 0),
        lastSyncAt: machines?.last_sync_at ?? null,
      });
    }

    if (url.pathname === "/api/auth/setup" && method === "POST") {
      if (!checkCsrf(request, url)) return jsonResponse(request, 403, { error: "Forbidden." });
      const existing = await getOwnerPassphraseHash(env);
      if (existing) return jsonResponse(request, 409, { error: "Owner passphrase is already configured." });
      const expectedSetup = typeof env.SETUP_TOKEN === "string" ? env.SETUP_TOKEN.trim() : "";
      if (!expectedSetup) {
        return jsonResponse(request, 403, {
          error: "Set OWNER_PASSPHRASE_HASH (or SETUP_TOKEN for first-time web setup) as a Worker secret.",
        });
      }
      const parsed = await readJsonBody(request);
      if (parsed.error) return jsonResponse(request, parsed.status, { error: parsed.error });
      const provided = typeof parsed.body?.setupToken === "string" ? parsed.body.setupToken.trim() : "";
      const passphrase = typeof parsed.body?.passphrase === "string" ? parsed.body.passphrase : "";
      if (!provided || !timingSafeEqual(encoder.encode(await sha256Hex(provided)), encoder.encode(await sha256Hex(expectedSetup)))) {
        return jsonResponse(request, 403, { error: "Invalid setup token." });
      }
      if (passphrase.length < 12) {
        return jsonResponse(request, 400, { error: "Passphrase must be at least 12 characters." });
      }
      const hash = await hashPassphrase(passphrase);
      await env.DB.prepare(
        "INSERT INTO owner_config (key, value, updated_at) VALUES ('passphrase_hash', ?, ?)",
      ).bind(hash, new Date().toISOString()).run();
      return jsonResponse(request, 200, { ok: true });
    }

    if (url.pathname === "/api/auth/login" && method === "POST") {
      if (!checkCsrf(request, url)) return jsonResponse(request, 403, { error: "Forbidden." });
      const passHash = await getOwnerPassphraseHash(env);
      if (!passHash) {
        return jsonResponse(request, 503, { error: "Owner passphrase is not configured yet. Set OWNER_PASSPHRASE_HASH secret." });
      }
      const rate = await checkLoginRateLimit(request, env);
      if (rate.limited) {
        return jsonResponse(
          request,
          429,
          { error: `Too many login attempts. Try again in ${rate.retryAfter}s.` },
          { "Retry-After": String(rate.retryAfter) },
        );
      }
      const parsed = await readJsonBody(request);
      if (parsed.error) return jsonResponse(request, parsed.status, { error: parsed.error });
      const passphrase = typeof parsed.body?.passphrase === "string" ? parsed.body.passphrase : "";
      const valid = await verifyPassphrase(passphrase, passHash);
      if (!valid) {
        await recordLoginFailure(env, rate.ipHash);
        return jsonResponse(request, 401, { error: "Invalid passphrase." });
      }
      await env.DB.prepare("DELETE FROM login_attempts WHERE ip_hash = ?").bind(rate.ipHash).run();
      const nowIso = new Date().toISOString();
      await env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(nowIso).run();
      const sessionToken = randomBase64Url(32);
      const sessionHash = await sha256Hex(sessionToken);
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      const ua = String(request.headers.get("user-agent") ?? "").slice(0, 200);
      await env.DB.prepare(
        "INSERT INTO sessions (token_hash, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?)",
      ).bind(sessionHash, nowIso, expiresAt, ua).run();
      return jsonResponse(
        request,
        200,
        { ok: true, expiresAt },
        { "Set-Cookie": makeSessionCookie(sessionToken, isHttps, Math.floor(SESSION_TTL_MS / 1000)) },
      );
    }

    if (url.pathname === "/api/auth/logout" && method === "POST") {
      if (!checkCsrf(request, url)) return jsonResponse(request, 403, { error: "Forbidden." });
      const auth = await authenticateRequest(request, env);
      if (auth?.sessionHash) {
        await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(auth.sessionHash).run();
      }
      return jsonResponse(
        request,
        200,
        { ok: true },
        { "Set-Cookie": makeSessionCookie("", isHttps, 0) },
      );
    }

    // All remaining /api/* routes require authentication.
    if (url.pathname.startsWith("/api/")) {
      const auth = await authenticateRequest(request, env);
      if (!auth) return jsonResponse(request, 401, { error: "Authentication required." });
      const isMutation = !["GET", "HEAD", "OPTIONS"].includes(method);
      if (auth.type === "owner" && isMutation && !checkCsrf(request, url)) {
        return jsonResponse(request, 403, { error: "Forbidden." });
      }

      if (url.pathname === "/api/limits" && method === "GET") {
        if (!hasScope(auth, ["owner", "limits:read", "usage:read"])) {
          return jsonResponse(request, 403, { error: "Token lacks limits:read scope." });
        }
        const machine = url.searchParams.get("machine");
        const { limits, latestSyncAt } = await readMergedLimits(env, machine || null);
        return jsonResponse(request, 200, {
          limits,
          readAt: new Date().toISOString(),
          syncedAt: latestSyncAt,
          mode: "cloudflare",
        });
      }

function summarizeWidgetAccount(account) {
  const rawWindows = Array.isArray(account.windows) ? account.windows : [];
  const windows = rawWindows.map((w) => {
    const used = Number.isFinite(w.usedPercent) ? Math.max(0, Math.min(100, Math.round(w.usedPercent * 10) / 10)) : 0;
    const rem = Math.max(0, Math.round(100 - used));
    return {
      id: w.id,
      label: w.label,
      kind: w.kind,
      usedPercent: used,
      remainingPercent: rem,
      resetsAt: w.resetsAt ?? null,
    };
  });
  const isZero = (w) => w.remainingPercent === 0;
  const weekly = windows.filter((w) => w.kind === "weekly");
  const overallWeekly = weekly.filter((w) => w.id === "seven_day" || /^weekly$/i.test(String(w.label ?? "").trim()));
  const weeklyExhausted = weekly.length > 0 && (overallWeekly.length > 0 ? overallWeekly.some(isZero) : weekly.every(isZero));
  const monthly = windows.filter((w) => w.kind === "monthly" && !/\bmcp\b/i.test(String(w.label ?? "")));
  const monthlyExhausted = monthly.length > 0 && monthly.every(isZero);
  const session = windows.filter((w) => w.kind === "session");
  const sessionExhausted = session.length > 0 && session.every(isZero);
  const exhausted = weeklyExhausted || monthlyExhausted;
  const available = windows.length > 0 && !exhausted && !sessionExhausted;

  const primary =
    (weeklyExhausted ? (overallWeekly.find(isZero) ?? weekly.find(isZero)) : null) ??
    (monthlyExhausted ? monthly.find(isZero) : null) ??
    overallWeekly[0] ??
    weekly[0] ??
    monthly[0] ??
    session[0] ??
    windows[0] ??
    null;

  return {
    id: account.id,
    provider: account.provider,
    label: account.label ?? account.provider,
    available,
    exhausted,
    stale: Boolean(account.stale),
    checkedAt: account.checkedAt ?? null,
    primaryRemainingPercent: primary ? primary.remainingPercent : null,
    primaryWindowLabel: primary ? primary.label : null,
    primaryResetsAt: primary ? primary.resetsAt : null,
    windows,
    unavailable: account.unavailable?.message ?? null,
  };
}

function summarizeSnapshotSpend(rows) {
  let costUsd = 0;
  let totalTokens = 0;
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload_json);
      costUsd += Number(payload?.summary?.costUsd) || 0;
      totalTokens += Number(payload?.summary?.totalTokens) || 0;
    } catch {
      // Skip malformed snapshot.
    }
  }
  return { costUsd: Number(costUsd.toFixed(2)), totalTokens };
}

      if (url.pathname === "/api/widget" && method === "GET") {
        if (!hasScope(auth, ["owner", "limits:read", "usage:read"])) {
          return jsonResponse(request, 403, { error: "Token lacks limits:read scope." });
        }
        const machine = url.searchParams.get("machine");
        const canReadSpend = hasScope(auth, ["owner", "usage:read"]) && url.searchParams.get("spend") !== "0";
        const { limits, latestSyncAt } = await readMergedLimits(env, machine || null);
        let spend = null;
        if (canReadSpend) {
          const queryFor = (kind) =>
            (machine
              ? env.DB.prepare("SELECT payload_json FROM snapshots WHERE kind = ? AND machine_id = ?").bind(kind, machine)
              : env.DB.prepare("SELECT payload_json FROM snapshots WHERE kind = ?").bind(kind)
            ).all();
          const [d1Rows, d7Rows] = await Promise.all([queryFor("usage:1"), queryFor("usage:7")]);
          const today = summarizeSnapshotSpend(d1Rows.results ?? []);
          const week = summarizeSnapshotSpend(d7Rows.results ?? []);
          spend = {
            todayUsd: today.costUsd,
            weekUsd: week.costUsd,
            todayTokens: today.totalTokens,
            weekTokens: week.totalTokens,
          };
        }
        return jsonResponse(request, 200, {
          mode: "cloudflare",
          readAt: new Date().toISOString(),
          syncedAt: latestSyncAt,
          limits: limits.map(summarizeWidgetAccount),
          spend,
        });
      }

      if (url.pathname === "/api/dashboard" && method === "GET") {
        if (!hasScope(auth, ["owner", "usage:read"])) {
          return jsonResponse(request, 403, { error: "Token lacks usage:read scope." });
        }
        const days = pickPeriodDays(url);
        const machine = url.searchParams.get("machine");
        const kind = `usage:${days}`;
        const [{ limits, latestSyncAt }, { results: rows }] = await Promise.all([
          readMergedLimits(env, machine || null),
          (machine
            ? env.DB.prepare(
                "SELECT s.machine_id, m.label AS machine_label, s.payload_json, s.updated_at FROM snapshots s JOIN machines m ON m.id = s.machine_id WHERE s.kind = ? AND s.machine_id = ?",
              ).bind(kind, machine)
            : env.DB.prepare(
                "SELECT s.machine_id, m.label AS machine_label, s.payload_json, s.updated_at FROM snapshots s JOIN machines m ON m.id = s.machine_id WHERE s.kind = ?",
              ).bind(kind)
          ).all(),
        ]);
        const snapshots = [];
        for (const row of rows) {
          try {
            snapshots.push({
              machineId: row.machine_id,
              machineLabel: row.machine_label,
              payload: JSON.parse(row.payload_json),
              updatedAt: row.updated_at,
            });
          } catch {
            // Skip malformed row.
          }
        }
        return jsonResponse(request, 200, mergeUsageSnapshots(snapshots, days, limits, latestSyncAt));
      }

      if (url.pathname === "/api/sync" && method === "POST") {
        if (!hasScope(auth, ["sync"])) {
          return jsonResponse(request, 403, { error: "Sync endpoint requires a sync-scoped Bearer token." });
        }
        const parsed = await readJsonBody(request, MAX_SYNC_BYTES);
        if (parsed.error) return jsonResponse(request, parsed.status, { error: parsed.error });
        if (containsSecretLeak(parsed.rawText)) {
          return jsonResponse(request, 422, { error: "Rejected payload: appears to contain raw credentials or tokens." });
        }
        const body = parsed.body;
        const machineId = typeof body?.machineId === "string" ? body.machineId.trim() : "";
        if (!MACHINE_ID_PATTERN.test(machineId)) {
          return jsonResponse(request, 400, { error: "Invalid machineId (use 1-64 alphanumeric, dot, dash, or underscore chars)." });
        }
        const label = typeof body?.machineLabel === "string" && body.machineLabel.trim()
          ? body.machineLabel.trim().slice(0, 80)
          : machineId;
        const platform = typeof body?.platform === "string" ? body.platform.trim().slice(0, 40) : null;
        const nowIso = new Date().toISOString();

        const hasLimits = Array.isArray(body?.limits);
        const usageMap = body?.usage && typeof body.usage === "object" && !Array.isArray(body.usage) ? body.usage : null;
        const usageKeys = usageMap ? Object.keys(usageMap).filter((k) => ["1", "7", "30", "90"].includes(k)) : [];
        if (!hasLimits && usageKeys.length === 0) {
          return jsonResponse(request, 400, { error: "Sync payload must include limits and/or usage snapshots." });
        }

        const skill = cleanSkillAccounts(body?.skill);
        const statements = [
          env.DB.prepare(
            `INSERT INTO machines (id, label, platform, last_sync_at, last_limits_at, last_usage_at, skill_json)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               label = excluded.label,
               platform = COALESCE(excluded.platform, machines.platform),
               last_sync_at = excluded.last_sync_at,
               last_limits_at = COALESCE(excluded.last_limits_at, machines.last_limits_at),
               last_usage_at = COALESCE(excluded.last_usage_at, machines.last_usage_at),
               skill_json = COALESCE(excluded.skill_json, machines.skill_json)`,
          ).bind(machineId, label, platform, nowIso, hasLimits ? nowIso : null, usageKeys.length > 0 ? nowIso : null, skill ? JSON.stringify(skill) : null),
        ];

        if (hasLimits) {
          statements.push(
            env.DB.prepare(
              `INSERT INTO snapshots (machine_id, kind, payload_json, updated_at)
               VALUES (?, 'limits', ?, ?)
               ON CONFLICT(machine_id, kind) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
            ).bind(machineId, JSON.stringify(body.limits), nowIso),
          );
        }
        for (const dayKey of usageKeys) {
          const snap = usageMap[dayKey];
          if (!snap || typeof snap !== "object") continue;
          statements.push(
            env.DB.prepare(
              `INSERT INTO snapshots (machine_id, kind, payload_json, updated_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(machine_id, kind) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
            ).bind(machineId, `usage:${dayKey}`, JSON.stringify(snap), nowIso),
          );
        }

        await env.DB.batch(statements);
        return jsonResponse(request, 200, {
          ok: true,
          machineId,
          syncedAt: nowIso,
          stored: { limits: hasLimits, usageDays: usageKeys.map(Number) },
        });
      }

      if (url.pathname === "/api/renewals" && method === "PUT") {
        if (!hasScope(auth, ["owner"])) return jsonResponse(request, 403, { error: "Owner session required." });
        const parsed = await readJsonBody(request);
        if (parsed.error) return jsonResponse(request, parsed.status, { error: parsed.error });
        const accountId = parsed.body?.accountId;
        const date = parsed.body?.date;
        const cadence = parsed.body?.cadence ?? "monthly";
        if (typeof accountId !== "string" || !ACCOUNT_ID_PATTERN.test(accountId)) {
          return jsonResponse(request, 400, { error: "Unknown or invalid account ID." });
        }
        if (date === null || date === undefined || date === "") {
          await env.DB.prepare("DELETE FROM renewal_overrides WHERE account_id = ?").bind(accountId).run();
        } else {
          if (!parseYmd(date)) return jsonResponse(request, 400, { error: "Renewal date must be a valid YYYY-MM-DD date." });
          if (!VALID_CADENCES.has(cadence)) {
            return jsonResponse(request, 400, { error: "Cadence must be monthly, quarterly, annual, or none." });
          }
          await env.DB.prepare(
            `INSERT INTO renewal_overrides (account_id, date, cadence, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(account_id) DO UPDATE SET date = excluded.date, cadence = excluded.cadence, updated_at = excluded.updated_at`,
          ).bind(accountId, date.trim(), cadence, new Date().toISOString()).run();
        }
        const { limits, latestSyncAt } = await readMergedLimits(env);
        return jsonResponse(request, 200, { limits, readAt: new Date().toISOString(), syncedAt: latestSyncAt });
      }

      if (url.pathname === "/api/tokens" && method === "GET") {
        if (!hasScope(auth, ["owner"])) return jsonResponse(request, 403, { error: "Owner session required." });
        const { results } = await env.DB.prepare(
          "SELECT id, name, scope, token_prefix, created_at, last_used_at, revoked_at FROM api_tokens ORDER BY created_at DESC",
        ).all();
        return jsonResponse(request, 200, { tokens: results });
      }

      if (url.pathname === "/api/tokens" && method === "POST") {
        if (!hasScope(auth, ["owner"])) return jsonResponse(request, 403, { error: "Owner session required." });
        const parsed = await readJsonBody(request);
        if (parsed.error) return jsonResponse(request, parsed.status, { error: parsed.error });
        const name = typeof parsed.body?.name === "string" ? parsed.body.name.trim().slice(0, 64) : "";
        const scope = parsed.body?.scope;
        if (!name) return jsonResponse(request, 400, { error: "Token name is required." });
        if (!VALID_SCOPES.has(scope)) {
          return jsonResponse(request, 400, { error: "Scope must be sync, limits:read, or usage:read." });
        }
        const id = crypto.randomUUID();
        const rawToken = `${TOKEN_PREFIXES[scope]}${randomBase64Url(32)}`;
        const tokenHash = await sha256Hex(rawToken);
        const tokenPrefix = rawToken.slice(0, 14);
        const nowIso = new Date().toISOString();
        await env.DB.prepare(
          "INSERT INTO api_tokens (id, name, scope, token_hash, token_prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).bind(id, name, scope, tokenHash, tokenPrefix, nowIso).run();
        return jsonResponse(request, 201, {
          token: rawToken,
          meta: { id, name, scope, token_prefix: tokenPrefix, created_at: nowIso, last_used_at: null, revoked_at: null },
        });
      }

      if (url.pathname.startsWith("/api/tokens/") && method === "DELETE") {
        if (!hasScope(auth, ["owner"])) return jsonResponse(request, 403, { error: "Owner session required." });
        const id = decodeURIComponent(url.pathname.slice("/api/tokens/".length));
        if (!id) return jsonResponse(request, 400, { error: "Token ID required." });
        await env.DB.prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
          .bind(new Date().toISOString(), id)
          .run();
        return jsonResponse(request, 200, { ok: true });
      }

      if (url.pathname === "/api/skill" && method === "GET") {
        if (!hasScope(auth, ["owner"])) return jsonResponse(request, 403, { error: "Owner session required." });
        const { results } = await env.DB.prepare(
          "SELECT id, label, last_sync_at, skill_json FROM machines ORDER BY last_sync_at DESC",
        ).all();
        return jsonResponse(request, 200, {
          canInstall: false,
          machines: results.map((m) => ({
            id: m.id,
            label: m.label,
            updatedAt: m.last_sync_at,
            accounts: m.skill_json ? JSON.parse(m.skill_json) : null,
          })),
        });
      }

      if (url.pathname === "/api/machines" && method === "GET") {
        if (!hasScope(auth, ["owner"])) return jsonResponse(request, 403, { error: "Owner session required." });
        const { results } = await env.DB.prepare(
          "SELECT id, label, platform, last_sync_at, last_limits_at, last_usage_at FROM machines ORDER BY last_sync_at DESC",
        ).all();
        return jsonResponse(request, 200, { machines: results });
      }

      if (url.pathname.startsWith("/api/machines/") && method === "DELETE") {
        if (!hasScope(auth, ["owner"])) return jsonResponse(request, 403, { error: "Owner session required." });
        const id = decodeURIComponent(url.pathname.slice("/api/machines/".length));
        if (!MACHINE_ID_PATTERN.test(id)) return jsonResponse(request, 400, { error: "Invalid machine ID." });
        await env.DB.batch([
          env.DB.prepare("DELETE FROM snapshots WHERE machine_id = ?").bind(id),
          env.DB.prepare("DELETE FROM machines WHERE id = ?").bind(id),
        ]);
        return jsonResponse(request, 200, { ok: true });
      }

      return jsonResponse(request, 404, { error: "Not found." });
    }

    // Serve static frontend assets with strict security headers.
    if (!env.ASSETS) return jsonResponse(request, 404, { error: "Static assets binding unavailable." });
    const assetResponse = await env.ASSETS.fetch(request);
    const headers = new Headers(assetResponse.headers);
    for (const [k, v] of Object.entries(securityHeaders(isHttps, false))) headers.set(k, v);
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers,
    });
  },
};
