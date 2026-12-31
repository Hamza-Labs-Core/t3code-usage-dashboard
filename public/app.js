const $ = (id) => document.getElementById(id);

const PROVIDERS = {
  claude: { label: "Claude Code", color: "#d97757" },
  codex: { label: "Codex", color: "var(--contrast-foreground)" },
  grok: { label: "Grok Build", color: "color-mix(in oklab, var(--contrast-foreground) 72%, var(--background))" },
  cursor: { label: "Cursor", color: "#8b8b8b" },
  opencode: { label: "OpenCode", color: "#5b9bbd" },
  antigravity: { label: "Antigravity", color: "#8c7bd1" },
  pi: { label: "Pi", color: "#4d9f8a" },
  muse: { label: "Muse Code", color: "#0866ff" },
  zai: { label: "Z.ai / GLM", color: "#3fa37a" },
  kimi: { label: "Kimi Code", color: "#c9a13b" },
};
const providerLabel = (provider) => PROVIDERS[provider]?.label ?? provider ?? "Unknown";
const providerColor = (provider) => PROVIDERS[provider]?.color ?? "var(--muted-foreground)";
const ACCOUNT_SHADES = [
  (base) => base,
  (base) => `color-mix(in oklab, ${base} 58%, #ffffff)`,
  (base) => `color-mix(in oklab, ${base} 65%, #1c1917)`,
  (base) => `color-mix(in oklab, ${base} 38%, #ffffff)`,
  (base) => `color-mix(in oklab, ${base} 72%, #fbbf24)`,
  (base) => `color-mix(in oklab, ${base} 72%, #60a5fa)`,
];
function accountColor(provider, index) {
  const base = providerColor(provider);
  return ACCOUNT_SHADES[index % ACCOUNT_SHADES.length](base);
}
const MODEL_COLORS = [
  "#d97757",
  "#8c7bd1",
  "#5b9bbd",
  "#3fa37a",
  "#c9a13b",
  "#e06c9f",
  "#4ecdc4",
  "#f5f5f5",
];
const OTHER_MODEL_COLOR = "#737373";
const MAX_MODEL_SERIES = 8;
const OTHER_MODEL_KEY = "__other_models";
const modelSeriesKey = (model) => `model:${encodeURIComponent(model)}`;
const isModelSeriesHidden = (key) => state.hiddenModels.has(key);

const seriesKey = (provider, accountId) =>
  accountId ? `${encodeURIComponent(provider)}:${encodeURIComponent(accountId)}` : encodeURIComponent(provider);
const isSeriesHidden = (provider, accountId) =>
  state.hiddenSeries.has(seriesKey(provider, null)) ||
  (Boolean(accountId) && state.hiddenSeries.has(seriesKey(provider, accountId)));
const ink = (percent) => `color-mix(in oklab, var(--foreground) ${percent}%, var(--background))`;
const TYPE_COLORS = { input: ink(60), cacheRead: ink(30), cacheWrite: ink(72), output: ink(100) };

const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usdWhole = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const compactFmt = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const countFmt = new Intl.NumberFormat();
const formatUsd = (value) => usd.format(value ?? 0);
const formatTokens = (value) => compactFmt.format(value ?? 0);
const formatCount = (value) => countFmt.format(Math.round(value ?? 0));
const formatPercent = (share) => {
  const percent = share * 100;
  if (percent > 0 && percent < 1) return "<1%";
  return `${Math.round(percent)}%`;
};
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const plural = (count, one, other) => `${formatCount(count)} ${count === 1 ? one : other}`;

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
const dayShort = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const hourShort = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function readPreference(key, fallback, valid) {
  try {
    const value = localStorage.getItem(`usage.${key}`);
    return value !== null && valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}
function writePreference(key, value) {
  try { localStorage.setItem(`usage.${key}`, value); } catch { /* storage unavailable */ }
}

function readHiddenSeries() {
  try {
    const parsed = JSON.parse(localStorage.getItem("usage.hiddenSeries") ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string").slice(0, 64) : []);
  } catch {
    return new Set();
  }
}
function writeHiddenSeries(activeSeries = null) {
  if (activeSeries) {
    const activeKeys = new Set(activeSeries.map((s) => s.key));
    const knownProviders = new Set([...Object.keys(PROVIDERS), ...activeSeries.map((s) => s.provider)].map((p) => seriesKey(p, null)));
    for (const key of [...state.hiddenSeries]) {
      if (!activeKeys.has(key) && !knownProviders.has(key)) state.hiddenSeries.delete(key);
    }
  }
  writePreference("hiddenSeries", JSON.stringify([...state.hiddenSeries].slice(0, 64)));
}

function readHiddenModels() {
  try {
    const parsed = JSON.parse(localStorage.getItem("usage.hiddenModels") ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string").slice(0, 64) : []);
  } catch {
    return new Set();
  }
}
function writeHiddenModels(activeSeries = null) {
  if (activeSeries) {
    const activeKeys = new Set(activeSeries.map((s) => s.key));
    for (const key of [...state.hiddenModels]) {
      if (!activeKeys.has(key)) state.hiddenModels.delete(key);
    }
  }
  writePreference("hiddenModels", JSON.stringify([...state.hiddenModels].slice(0, 64)));
}

const timeShort = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

function parseConnectHash(hash = location.hash) {
  if (typeof hash !== "string" || !hash.startsWith("#connect?")) return null;
  const params = new URLSearchParams(hash.slice("#connect?".length));
  const port = Number(params.get("port"));
  const reqState = params.get("state") ?? "";
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(reqState)) return null;
  const machine = (params.get("machine") ?? "New machine").trim().slice(0, 64) || "New machine";
  const platform = (params.get("platform") ?? "").trim().slice(0, 40);
  return { port, state: reqState, machine, platform };
}

const initialConnectReq = parseConnectHash();
const initialConnectedBanner = location.hash === "#connected";
if (initialConnectedBanner) {
  history.replaceState(null, "", `${location.pathname}${location.search}`);
}

const state = {
  mode: "local",
  configured: true,
  authenticated: true,
  accessOpen: false,
  accessLoading: false,
  skillOpen: location.hash === "#skill",
  skill: null,
  skillBusy: false,
  skillError: null,
  connectReq: initialConnectReq,
  connectBusy: false,
  connectError: null,
  connectedNotice: initialConnectedBanner,
  tokens: [],
  machines: [],
  newToken: null,
  authError: null,
  authBusy: false,
  days: Number(readPreference("days", "7", (v) => ["1", "7", "30", "90"].includes(v))),
  metric: readPreference("metric", "cost", (v) => ["cost", "tokens", "limits"].includes(v)),
  groupBy: readPreference("groupBy", "provider", (v) => v === "provider" || v === "model"),
  autoRefresh: readPreference("autoRefresh", "1", (v) => v === "0" || v === "1") === "1",
  breakdown: "model",
  data: null,
  limits: null,
  loading: false,
  bgRefreshing: false,
  requestId: 0,
  editingRenewal: null,
  savingRenewal: false,
  hiddenSeries: readHiddenSeries(),
  hiddenModels: readHiddenModels(),
  error: null,
  retryAttempt: 0,
  nextRetryAt: null,
};

function windowBounds(days = state.days) {
  const until = Date.now();
  if (days === 1) return { since: until - 86400000, until };
  const start = new Date(until);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  return { since: start.getTime(), until };
}

function periodsFor(meta) {
  const hourly = meta.untilMs - meta.sinceMs <= 36 * 3600000;
  if (hourly) {
    const periods = [];
    for (let hour = Math.floor(meta.sinceMs / 3600000); hour <= Math.floor((meta.untilMs - 1) / 3600000); hour++) {
      periods.push(new Date(hour * 3600000).toISOString());
    }
    return { hourly, periods };
  }
  const periods = [];
  for (let at = meta.sinceMs + 12 * 3600000; ; at += 86400000) {
    const key = dayKey.format(new Date(Math.min(at, meta.untilMs)));
    if (periods.at(-1) !== key) periods.push(key);
    if (at >= meta.untilMs) break;
  }
  return { hourly, periods };
}
const formatPeriod = (period, hourly) =>
  hourly ? hourShort.format(new Date(period)) : dayShort.format(new Date(`${period}T12:00:00`));

// Each period's response is reused for a minute, and the other periods are fetched in the
// background after the first load, so switching periods renders without waiting on the server.
const periodCache = new Map();
const PERIOD_TTL_MS = 60000;
const LIMITS_POLL_MS = 60000;
const USAGE_POLL_MS = 120000;
const USAGE_TIMEOUT_MS = 45000;
const LIMITS_TIMEOUT_MS = 15000;
const RETRY_DELAYS_MS = [5000, 10000, 20000, 30000];
let cacheEpoch = 0;
let limitsVersion = 0;
let renewalSaveId = 0;
let lastUsageAt = 0;
let lastLimitsAt = 0;
let foregroundController = null;
let prefetchController = null;
let backgroundController = null;

const activeView = () => (state.metric === "limits" ? "limits" : "usage");
const hasActiveViewData = () => (activeView() === "limits" ? state.limits !== null : state.data !== null);

class RequestError extends Error {
  constructor(message, { code = "unknown", status = null, detail = "" } = {}) {
    super(message);
    this.name = "RequestError";
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

function classifyError(error, { view = activeView() } = {}) {
  const at = Date.now();
  if (error instanceof RequestError) {
    if (error.code === "timeout") {
      return {
        view,
        code: "timeout",
        title: "Request timed out",
        message: error.message,
        detail: view === "limits"
          ? "A provider quota API took too long to respond."
          : "The local server took longer than expected while scanning usage files.",
        at,
        dismissed: false,
      };
    }
    if (error.code === "http") {
      return {
        view,
        code: "http",
        status: error.status,
        title: error.status >= 500 ? `Server error (HTTP ${error.status})` : `Request failed (HTTP ${error.status})`,
        message: error.message,
        detail: error.detail || "The local dashboard server returned an unexpected error.",
        at,
        dismissed: false,
      };
    }
    if (error.code === "parse") {
      return {
        view,
        code: "parse",
        title: "Invalid server response",
        message: error.message,
        detail: "The response from the local server was truncated or malformed.",
        at,
        dismissed: false,
      };
    }
  }
  const isNetwork =
    (typeof navigator !== "undefined" && navigator.onLine === false) ||
    error instanceof TypeError ||
    /failed to fetch|networkerror|load failed/i.test(error?.message ?? "");
  if (isNetwork) {
    return {
      view,
      code: "offline",
      title: "Dashboard server unreachable",
      message: "Could not connect to the local usage server.",
      detail: "Check that local.usage-dashboard is running on 127.0.0.1:4789.",
      at,
      dismissed: false,
    };
  }
  return {
    view,
    code: "unknown",
    title: view === "limits" ? "Could not load limits" : "Could not load usage",
    message: error?.message || "An unexpected error occurred.",
    detail: "",
    at,
    dismissed: false,
  };
}

function clearError(view = null) {
  if (view && state.error && state.error.view !== view && state.error.view !== "global") return;
  state.error = null;
  state.retryAttempt = 0;
  state.nextRetryAt = null;
  syncControls();
  renderNotices();
  renderErrorView();
}

function handleUnauthorized() {
  if (state.mode !== "cloudflare") return false;
  foregroundController?.abort();
  backgroundController?.abort();
  prefetchController?.abort();
  state.authenticated = false;
  state.accessOpen = false;
  state.skill = null;
  state.loading = false;
  state.bgRefreshing = false;
  state.data = null;
  state.limits = null;
  state.error = null;
  state.nextRetryAt = null;
  state.retryAttempt = 0;
  periodCache.clear();
  syncControls();
  renderAuthView();
  renderNotices();
  renderErrorView();
  return true;
}

function recordError(error, { view = activeView(), scheduleAutoRetry = true } = {}) {
  if (error instanceof RequestError && error.status === 401 && handleUnauthorized()) return;
  state.error = classifyError(error, { view });
  if (scheduleAutoRetry && state.autoRefresh) {
    state.retryAttempt += 1;
    const delay = RETRY_DELAYS_MS[Math.min(state.retryAttempt - 1, RETRY_DELAYS_MS.length - 1)];
    state.nextRetryAt = Date.now() + delay;
  } else {
    state.nextRetryAt = null;
  }
  syncControls();
  renderNotices();
  renderErrorView();
}

function setLoading(loading) {
  state.loading = loading;
  document.body.classList.toggle("loading", loading && hasActiveViewData());
  syncControls();
  renderErrorView();
}

async function fetchJsonWithTimeout(url, parentSignal, options = {}) {
  const { timeoutMs = USAGE_TIMEOUT_MS, ...fetchOptions } = options;
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort(parentSignal.reason);
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort(parentSignal.reason);
    else parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(url, { ...fetchOptions, signal: controller.signal, cache: "no-store" });
    const text = await response.text();
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        if (!response.ok) {
          throw new RequestError(`Server returned HTTP ${response.status}.`, { code: "http", status: response.status });
        }
        throw new RequestError("Could not parse the dashboard response.", { code: "parse" });
      }
    }
    if (!response.ok) {
      throw new RequestError(body?.error ?? `Server returned HTTP ${response.status}.`, {
        code: "http",
        status: response.status,
      });
    }
    if (!body || typeof body !== "object") {
      throw new RequestError("The dashboard server returned an empty response.", { code: "parse" });
    }
    return body;
  } catch (error) {
    if (timedOut) {
      throw new RequestError(`Timed out after ${Math.round(timeoutMs / 1000)}s.`, { code: "timeout" });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

async function fetchPeriod(days, { force = false, signal, epoch = cacheEpoch } = {}) {
  const startedAt = Date.now();
  const startedLimitsVersion = limitsVersion;
  const query = new URLSearchParams({ ...windowBounds(days), days: String(days), timeZone });
  if (force) query.set("refresh", "1");
  const raw = await fetchJsonWithTimeout(`/api/dashboard?${query}`, signal, { timeoutMs: USAGE_TIMEOUT_MS });
  // Never let an older in-flight dashboard response revert a newer renewal save.
  const body = startedLimitsVersion !== limitsVersion && state.limits
    ? { ...raw, limits: state.limits }
    : raw;
  if (epoch === cacheEpoch) {
    const held = periodCache.get(days);
    if (!held || held.startedAt <= startedAt) periodCache.set(days, { data: body, at: Date.now(), startedAt });
    if (startedLimitsVersion === limitsVersion) lastLimitsAt = Math.max(lastLimitsAt, Date.now());
  }
  return body;
}

async function prefetchOtherPeriods() {
  if (state.metric === "limits") return;
  prefetchController?.abort();
  const controller = new AbortController();
  prefetchController = controller;
  const epoch = cacheEpoch;
  try {
    // Prefetch common short windows; 90d scans much more history and loads on demand.
    for (const days of [1, 7, 30]) {
      if (controller.signal.aborted || epoch !== cacheEpoch) return;
      const held = periodCache.get(days);
      if (held && Date.now() - held.at < PERIOD_TTL_MS) continue;
      try {
        await fetchPeriod(days, { signal: controller.signal, epoch });
      } catch {
        if (controller.signal.aborted) return;
        // Otherwise the period loads on demand.
      }
    }
  } finally {
    if (prefetchController === controller) prefetchController = null;
  }
}

function applyLimits(limits, { updateTimestamp = true } = {}) {
  state.limits = limits;
  if (state.data) state.data = { ...state.data, limits };
  for (const [days, held] of periodCache) {
    periodCache.set(days, { ...held, data: { ...held.data, limits } });
  }
  if (updateTimestamp) lastLimitsAt = Date.now();
  clearError("limits");
  renderLimits();
}

async function refreshLimits({ force = true, showLoading = true } = {}) {
  const startedLimitsVersion = limitsVersion;
  if (showLoading) {
    const requestId = ++state.requestId;
    foregroundController?.abort();
    backgroundController?.abort();
    prefetchController?.abort();
    state.bgRefreshing = false;
    const controller = new AbortController();
    foregroundController = controller;
    setLoading(true);
    try {
      const body = await fetchJsonWithTimeout(`/api/limits${force ? "?refresh=1" : ""}`, controller.signal, {
        timeoutMs: LIMITS_TIMEOUT_MS,
      });
      if (requestId !== state.requestId || startedLimitsVersion !== limitsVersion) return;
      applyLimits(body.limits);
    } catch (error) {
      if (requestId !== state.requestId || controller.signal.aborted) return;
      recordError(error, { view: "limits" });
    } finally {
      if (requestId === state.requestId) {
        foregroundController = null;
        setLoading(false);
      }
    }
    return;
  }
  if (state.loading || state.bgRefreshing) return;
  backgroundController?.abort();
  const controller = new AbortController();
  backgroundController = controller;
  state.bgRefreshing = true;
  const requestId = state.requestId;
  try {
    const body = await fetchJsonWithTimeout(`/api/limits${force ? "?refresh=1" : ""}`, controller.signal, {
      timeoutMs: LIMITS_TIMEOUT_MS,
    });
    if (controller.signal.aborted || requestId !== state.requestId || startedLimitsVersion !== limitsVersion) return;
    applyLimits(body.limits);
  } catch (error) {
    if (controller.signal.aborted || requestId !== state.requestId) return;
    if (state.metric === "limits") recordError(error, { view: "limits" });
  } finally {
    if (backgroundController === controller) {
      backgroundController = null;
      state.bgRefreshing = false;
      syncAutoRefreshStatus();
    }
  }
}

async function refreshUsageInBackground({ force = false } = {}) {
  if (state.loading || state.bgRefreshing || state.metric === "limits") return;
  backgroundController?.abort();
  const controller = new AbortController();
  backgroundController = controller;
  state.bgRefreshing = true;
  const requestId = state.requestId;
  const days = state.days;
  const epoch = cacheEpoch;
  try {
    const body = await fetchPeriod(days, { force, signal: controller.signal, epoch });
    if (controller.signal.aborted || requestId !== state.requestId || days !== state.days) return;
    state.data = body;
    state.limits = body.limits ?? state.limits;
    lastUsageAt = Date.now();
    clearError("usage");
    render();
  } catch (error) {
    if (controller.signal.aborted || requestId !== state.requestId) return;
    if (state.metric !== "limits") recordError(error, { view: "usage" });
  } finally {
    if (backgroundController === controller) {
      backgroundController = null;
      state.bgRefreshing = false;
      syncAutoRefreshStatus();
    }
  }
}

async function load(force = false) {
  const requestId = ++state.requestId;
  const days = state.days;
  foregroundController?.abort();
  backgroundController?.abort();
  prefetchController?.abort();
  state.bgRefreshing = false;
  if (force) {
    cacheEpoch += 1;
    periodCache.clear();
  }
  const held = periodCache.get(days);
  if (held) {
    state.data = held.data;
    if (held.data.limits) state.limits = held.data.limits;
    if (Date.now() - held.at < PERIOD_TTL_MS) {
      foregroundController = null;
      clearError("usage");
      setLoading(false);
      render();
      prefetchOtherPeriods();
      return;
    }
    render();
  }
  const controller = new AbortController();
  foregroundController = controller;
  const epoch = cacheEpoch;
  setLoading(true);
  try {
    const body = await fetchPeriod(days, { force, signal: controller.signal, epoch });
    if (requestId !== state.requestId) return;
    state.data = body;
    state.limits = body.limits ?? state.limits;
    lastUsageAt = Date.now();
    clearError("usage");
    render();
    prefetchOtherPeriods();
  } catch (error) {
    if (requestId !== state.requestId || controller.signal.aborted) return;
    recordError(error, { view: "usage" });
  } finally {
    if (requestId === state.requestId) {
      foregroundController = null;
      setLoading(false);
    }
  }
}

function retryActiveView({ resetBackoff = true } = {}) {
  if (resetBackoff) {
    state.retryAttempt = 0;
    state.nextRetryAt = null;
  }
  if (state.metric === "limits") {
    refreshLimits({ force: true, showLoading: true });
  } else {
    load(true);
  }
}

function retryCountdownText() {
  if (!state.autoRefresh) return "Auto-refresh paused";
  if (state.loading || state.bgRefreshing) return "Retrying…";
  if (!state.nextRetryAt) return "";
  const secs = Math.max(1, Math.ceil((state.nextRetryAt - Date.now()) / 1000));
  return `Retrying in ${secs}s…`;
}

function syncAutoRefreshStatus() {
  const btn = $("autoRefresh");
  const label = $("autoRefreshLabel");
  if (!btn || !label) return;
  const view = activeView();
  const hasViewError = state.error && (state.error.view === view || state.error.view === "global");
  btn.setAttribute("aria-pressed", String(state.autoRefresh));
  if (!state.autoRefresh) {
    btn.dataset.status = "paused";
    label.textContent = "Paused";
    btn.setAttribute("aria-label", "Auto-refresh paused. Click to resume");
    btn.title = "Auto-refresh is paused. Click to enable automatic refreshes.";
  } else if (hasViewError && state.nextRetryAt) {
    const secs = Math.max(1, Math.ceil((state.nextRetryAt - Date.now()) / 1000));
    btn.dataset.status = "retrying";
    label.textContent = `Retry ${secs}s`;
    btn.setAttribute("aria-label", `Auto-refresh retrying in ${secs} seconds`);
    btn.title = `Retrying automatically in ${secs}s. Click to pause auto-refresh.`;
  } else if (hasViewError) {
    btn.dataset.status = "error";
    label.textContent = "Error";
    btn.setAttribute("aria-label", "Auto-refresh enabled, last refresh failed");
    btn.title = "Last refresh failed. Click to pause auto-refresh.";
  } else {
    btn.dataset.status = "ok";
    label.textContent = "Auto";
    const lastAt = view === "limits" ? lastLimitsAt : lastUsageAt;
    const intervalLabel = view === "limits" ? "every 1m" : "every 2m";
    btn.setAttribute("aria-label", `Auto-refresh enabled (${intervalLabel})`);
    btn.title = lastAt
      ? `Auto-refresh ${intervalLabel} · updated ${ago(new Date(lastAt).toISOString(), Date.now())}. Click to pause.`
      : `Auto-refresh ${intervalLabel}. Click to pause.`;
  }
  const countdown = retryCountdownText();
  for (const el of document.querySelectorAll(".retry-countdown")) {
    el.textContent = countdown;
  }
}

function syncControls() {
  for (const button of document.querySelectorAll("[data-days]")) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.days) === state.days));
  }
  for (const button of document.querySelectorAll("[data-metric]")) {
    button.setAttribute("aria-pressed", String(!state.skillOpen && !state.accessOpen && button.dataset.metric === state.metric));
  }
  const isCloudflare = state.mode === "cloudflare";
  const authed = !isCloudflare || state.authenticated;
  $("crumbRoot").textContent = isCloudflare ? "Cloudflare" : "Local";
  $("authView").hidden = authed;
  $("metricGroup").hidden = !authed;
  $("autoRefresh").hidden = !authed;
  $("refresh").hidden = !authed;
  $("accessBtn").hidden = !(isCloudflare && state.authenticated);
  $("accessBtn").setAttribute("aria-pressed", String(state.accessOpen));
  $("skillBtn").hidden = !authed;
  $("skillBtn").setAttribute("aria-pressed", String(state.skillOpen));
  $("skillView").hidden = !authed || !state.skillOpen || Boolean(state.connectReq);
  $("connectView").hidden = !authed || !state.connectReq;

  if (!authed) {
    $("periodGroup").hidden = true;
    $("windowLabel").hidden = true;
    $("crumbTitle").textContent = state.configured ? "Sign in" : "Setup";
    $("accessView").hidden = true;
    $("errorView").hidden = true;
    $("usageView").hidden = true;
    $("limitsView").hidden = true;
    return;
  }
  if (state.connectReq) {
    for (const id of ["periodGroup", "windowLabel", "accessView", "skillView", "errorView", "usageView", "limitsView"]) $(id).hidden = true;
    $("crumbTitle").textContent = "Connect device";
    syncAutoRefreshStatus();
    return;
  }
  if (state.skillOpen) {
    for (const id of ["periodGroup", "windowLabel", "accessView", "errorView", "usageView", "limitsView"]) $(id).hidden = true;
    $("crumbTitle").textContent = "Skill";
    $("refresh").setAttribute("aria-busy", String(state.skillBusy));
    $("refresh").disabled = state.skillBusy;
    $("refresh").setAttribute("aria-label", "Refresh skill status");
    syncAutoRefreshStatus();
    return;
  }
  if (state.accessOpen) {
    $("periodGroup").hidden = true;
    $("windowLabel").hidden = true;
    $("crumbTitle").textContent = "Access";
    $("accessView").hidden = false;
    $("errorView").hidden = true;
    $("usageView").hidden = true;
    $("limitsView").hidden = true;
    $("refresh").setAttribute("aria-busy", String(state.accessLoading));
    $("refresh").disabled = state.accessLoading;
    $("refresh").setAttribute("aria-label", "Refresh access status");
    syncAutoRefreshStatus();
    return;
  }
  const limits = state.metric === "limits";
  const hasData = hasActiveViewData();
  const showErrorPage = !hasData && Boolean((state.error && (state.error.view === activeView() || state.error.view === "global")) || state.loading);
  $("accessView").hidden = true;
  $("periodGroup").hidden = limits;
  $("windowLabel").hidden = limits || !state.data;
  $("crumbTitle").textContent = limits ? "Limits" : "Usage";
  $("errorView").hidden = !showErrorPage;
  $("usageView").hidden = limits || showErrorPage;
  $("limitsView").hidden = !limits || showErrorPage;
  $("refresh").setAttribute("aria-busy", String(state.loading));
  $("refresh").disabled = state.loading;
  $("refresh").setAttribute("aria-label", limits ? "Refresh limits" : "Refresh usage");
  syncAutoRefreshStatus();
}

function renderAuthView() {
  const host = $("authView");
  if (!host) return;
  if (state.mode !== "cloudflare" || state.authenticated) {
    if (host.dataset.authMode) {
      host.innerHTML = "";
      delete host.dataset.authMode;
    }
    return;
  }
  const desiredMode = state.configured ? "login" : "setup";
  // Mount the auth form once and update busy/error state in place.
  // Replacing <form> via innerHTML during submit detaches the active element and triggers
  // Safari AutoFill crashes when WBSAutoFillJavaScriptInjectionController fills or submits.
  if (host.dataset.authMode !== desiredMode) {
    host.dataset.authMode = desiredMode;
    if (desiredMode === "setup") {
      host.innerHTML = `<section class="auth-card">
        <h1>Complete owner setup</h1>
        <p>Set your owner passphrase using your one-time <code>SETUP_TOKEN</code> Worker secret, or configure <code>OWNER_PASSPHRASE_HASH</code> via <code>npm run cf:hash-passphrase</code>.</p>
        <form id="auth-setup-form" class="auth-form" method="post" action="/api/auth/setup" data-auth-setup-form>
          <input type="text" id="auth-setup-username" name="username" value="owner" autocomplete="username" tabindex="-1" aria-hidden="true" class="sr-only">
          <label class="auth-field" for="auth-setup-token">
            <span>Setup token</span>
            <input type="password" id="auth-setup-token" name="setupToken" autocomplete="off" required>
          </label>
          <label class="auth-field" for="auth-setup-passphrase">
            <span>New owner passphrase (min 12 chars)</span>
            <input type="password" id="auth-setup-passphrase" name="passphrase" minlength="12" autocomplete="new-password" required>
          </label>
          <p class="auth-error" role="alert" data-auth-error hidden></p>
          <button type="submit" class="btn-small primary" data-auth-submit>Save owner passphrase</button>
        </form>
      </section>`;
    } else {
      host.innerHTML = `<section class="auth-card">
        <h1>Sign in to Usage Dashboard</h1>
        <p data-auth-subtitle></p>
        <form id="auth-login-form" class="auth-form" method="post" action="/api/auth/login" data-auth-login-form>
          <input type="text" id="auth-username" name="username" value="owner" autocomplete="username" tabindex="-1" aria-hidden="true" class="sr-only">
          <label class="auth-field" for="auth-passphrase">
            <span>Owner passphrase</span>
            <input type="password" id="auth-passphrase" name="passphrase" autocomplete="current-password" required>
          </label>
          <p class="auth-error" role="alert" data-auth-error hidden></p>
          <button type="submit" class="btn-small primary" data-auth-submit>Sign in</button>
        </form>
      </section>`;
    }
  }
  const subtitleEl = host.querySelector("[data-auth-subtitle]");
  if (subtitleEl) {
    subtitleEl.textContent = state.connectReq
      ? `Sign in to approve connecting ${state.connectReq.machine} to this dashboard.`
      : "Private self-hosted dashboard. Only the owner can view usage and manage sync or agent tokens.";
  }
  const errEl = host.querySelector("[data-auth-error]");
  if (errEl) {
    errEl.textContent = state.authError ?? "";
    errEl.hidden = !state.authError;
  }
  const submitBtn = host.querySelector("[data-auth-submit]");
  if (submitBtn) {
    submitBtn.disabled = state.authBusy;
    submitBtn.textContent = desiredMode === "setup"
      ? (state.authBusy ? "Saving…" : "Save owner passphrase")
      : (state.authBusy ? "Signing in…" : "Sign in");
  }
  for (const input of host.querySelectorAll('input[type="password"]')) {
    input.readOnly = state.authBusy;
  }
}

function renderConnectView() {
  const host = $("connectView");
  if (!host) return;
  if (state.mode !== "cloudflare" || !state.authenticated || !state.connectReq) {
    host.innerHTML = "";
    return;
  }
  const req = state.connectReq;
  const errHtml = state.connectError ? `<p class="auth-error" role="alert">${escapeHtml(state.connectError)}</p>` : "";
  const disabled = state.connectBusy ? " disabled" : "";
  host.innerHTML = `<section class="auth-card">
    <h1>Connect ${escapeHtml(req.machine)}</h1>
    <p>Approve this device to sync its AI usage &amp; limits to your dashboard and install the read-only agent skill.</p>
    <dl class="connect-meta">
      <div><dt>Machine</dt><dd>${escapeHtml(req.machine)}</dd></div>
      ${req.platform ? `<div><dt>Platform</dt><dd>${escapeHtml(req.platform)}</dd></div>` : ""}
      <div><dt>Tokens</dt><dd><code>sync</code> (push only) + <code>limits:read</code> (agent skill)</dd></div>
      <div><dt>Callback</dt><dd><code>http://127.0.0.1:${req.port}/callback</code></dd></div>
    </dl>
    <p class="account-empty">You can revoke these tokens anytime from the Access panel.</p>
    ${errHtml}
    <div class="error-page-actions">
      <button type="button" class="btn-small primary" data-connect-approve${disabled}>${state.connectBusy ? "Creating tokens…" : "Approve & connect"}</button>
      <button type="button" class="btn-small" data-connect-cancel${disabled}>Cancel</button>
    </div>
  </section>`;
}

async function loadAccessPanel() {
  if (state.mode !== "cloudflare" || !state.authenticated) return;
  state.accessLoading = true;
  syncControls();
  renderAccessView();
  try {
    const [tokensRes, machinesRes] = await Promise.all([
      fetchJsonWithTimeout("/api/tokens", null, { timeoutMs: LIMITS_TIMEOUT_MS }),
      fetchJsonWithTimeout("/api/machines", null, { timeoutMs: LIMITS_TIMEOUT_MS }),
    ]);
    state.tokens = tokensRes.tokens ?? [];
    state.machines = machinesRes.machines ?? [];
    clearError("global");
  } catch (error) {
    recordError(error, { view: "global", scheduleAutoRetry: false });
  } finally {
    state.accessLoading = false;
    syncControls();
    renderAccessView();
  }
}

function renderAccessView() {
  const host = $("accessView");
  if (!host || !state.accessOpen) return;
  const prevForm = host.querySelector("[data-create-token-form]");
  const draftName = state.newToken ? "" : (prevForm?.querySelector('input[name="name"]')?.value ?? "");
  const draftScope = state.newToken ? "sync" : (prevForm?.querySelector('select[name="scope"]')?.value ?? "sync");
  const origin = window.location.origin;
  const reveal = state.newToken ? (() => {
    const cmd = state.newToken.scope === "sync"
      ? `node src/sync.js configure --url "${origin}"`
      : `node skills/usage-limits/scripts/usage-limits.mjs configure --url "${origin}"`;
    return `<div class="token-reveal" role="status">
      <strong>Token created (shown once — copy it now):</strong>
      <code>${escapeHtml(state.newToken.token)}</code>
      <span class="muted">Configure client:</span>
      <code>${escapeHtml(cmd)}</code>
      <div class="token-reveal-actions">
        <button type="button" class="btn-small primary" data-copy-token>Copy token</button>
        <button type="button" class="btn-small" data-dismiss-new-token>Done</button>
      </div>
    </div>`;
  })() : "";

  const tokenRows = state.tokens.map((tok) => {
    const revoked = Boolean(tok.revoked_at);
    const scopeClass = tok.scope === "sync" ? "sync" : "read";
    const lastUsed = tok.last_used_at ? ago(tok.last_used_at, Date.now()) : "never";
    return `<tr>
      <td class="left fg">${escapeHtml(tok.name)}</td>
      <td><span class="scope-pill ${scopeClass}">${escapeHtml(tok.scope)}</span></td>
      <td class="figure">${escapeHtml(tok.token_prefix)}…</td>
      <td class="hide-sm">${escapeHtml(lastUsed)}</td>
      <td>${revoked ? '<span class="muted">Revoked</span>' : `<button type="button" class="btn-small danger" data-revoke-token="${escapeHtml(tok.id)}">Revoke</button>`}</td>
    </tr>`;
  }).join("");

  const machineRows = state.machines.map((m) => `<tr>
    <td class="left fg">${escapeHtml(m.label)}</td>
    <td class="hide-sm">${escapeHtml(m.platform ?? "—")}</td>
    <td class="figure">${m.last_limits_at ? escapeHtml(ago(m.last_limits_at, Date.now())) : "—"}</td>
    <td class="figure">${m.last_usage_at ? escapeHtml(ago(m.last_usage_at, Date.now())) : "—"}</td>
    <td><button type="button" class="btn-small danger" data-delete-machine="${escapeHtml(m.id)}">Remove</button></td>
  </tr>`).join("");

  const connectCmd = `gauge connect "${origin}"`;
  const unixInstallConnect = `curl -fsSL https://gauge.hamzalabs.dev/install.sh | AGENT_GAUGE_CONNECT_URL="${origin}" bash`;
  const winInstallConnect = `$env:AGENT_GAUGE_CONNECT_URL="${origin}"; irm https://gauge.hamzalabs.dev/install.ps1 | iex`;

  host.innerHTML = `
    <section class="access-card">
      <div class="section-head">
        <h2>Connect another computer</h2>
        <div class="error-banner-actions">
          <button type="button" class="btn-small" data-close-access>Back to dashboard</button>
          <button type="button" class="btn-small danger" data-logout>Sign out</button>
        </div>
      </div>
      <p class="muted" style="margin:0;font-size:12px">Run one command on your other Mac, Linux, or Windows PC — it opens this page to approve in one click, creates tokens automatically, installs the agent skill, and starts background sync.</p>
      <ul class="skill-list">
        <li><span><code>${escapeHtml(unixInstallConnect)}</code><small>macOS / Linux — install &amp; connect in one step</small></span><button type="button" class="link-btn" data-copy="${escapeHtml(unixInstallConnect)}">Copy</button></li>
        <li><span><code>${escapeHtml(winInstallConnect)}</code><small>Windows (PowerShell) — install &amp; connect in one step</small></span><button type="button" class="link-btn" data-copy="${escapeHtml(winInstallConnect)}">Copy</button></li>
        <li><span><code>${escapeHtml(connectCmd)}</code><small>Already installed — pair this machine</small></span><button type="button" class="link-btn" data-copy="${escapeHtml(connectCmd)}">Copy</button></li>
      </ul>
    </section>
    <section class="access-card">
      <div class="section-head">
        <h2>Scoped API tokens</h2>
      </div>
      <p class="muted" style="margin:0;font-size:12px">Create least-privilege tokens: <code>sync</code> can only push snapshots from your machine; <code>limits:read</code> lets AI agents check limits without seeing usage history or modifying data.</p>
      <form class="access-form" data-create-token-form>
        <label class="auth-field">
          <span>Token name</span>
          <input type="text" name="name" placeholder="e.g. Mac Studio sync or Agent skill" maxlength="64" value="${escapeHtml(draftName)}" required>
        </label>
        <label class="auth-field">
          <span>Scope</span>
          <select name="scope">
            <option value="sync"${draftScope === "sync" ? " selected" : ""}>sync (push snapshots only)</option>
            <option value="limits:read"${draftScope === "limits:read" ? " selected" : ""}>limits:read (agent skill — limits only)</option>
            <option value="usage:read"${draftScope === "usage:read" ? " selected" : ""}>usage:read (limits + usage summary)</option>
          </select>
        </label>
        <button type="submit" class="btn-small primary">Create token</button>
      </form>
      ${reveal}
      <div class="table-wrap">
        <table>
          <thead><tr><th class="left">Name</th><th>Scope</th><th>Prefix</th><th class="hide-sm">Last used</th><th></th></tr></thead>
          <tbody>${tokenRows || '<tr class="empty-row"><td colspan="5">No API tokens created yet.</td></tr>'}</tbody>
        </table>
      </div>
    </section>
    <section class="access-card">
      <div class="section-head">
        <h2>Synced machines</h2>
        <span class="account-meta">${state.machines.length} connected</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th class="left">Machine</th><th class="hide-sm">Platform</th><th>Limits sync</th><th>Usage sync</th><th></th></tr></thead>
          <tbody>${machineRows || '<tr class="empty-row"><td colspan="5">No machines synced yet. Create a <code>sync</code> token above and run <code>node src/sync.js configure</code>.</td></tr>'}</tbody>
        </table>
      </div>
    </section>
  `;
}

/* ---------- Skill page ---------- */

const SKILL_STATUS = {
  installed: { text: "Installed", tone: "ok" },
  different: { text: "Different version", tone: "warn" },
  missing: { text: "Not installed", tone: "off" },
};
const SKILL_PROMPTS = [
  "Which account has the most quota left?",
  "Check my limits before starting this.",
  "When does my weekly limit reset?",
];

async function loadSkillPage({ install = false } = {}) {
  if (state.skillBusy || (state.mode === "cloudflare" && !state.authenticated)) return;
  state.skillBusy = true;
  state.skillError = null;
  syncControls();
  renderSkillView();
  try {
    const options = install
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
      : {};
    state.skill = await fetchJsonWithTimeout(install ? "/api/skill/install" : "/api/skill", null, { ...options, timeoutMs: LIMITS_TIMEOUT_MS });
    if (state.skill.failed?.length) state.skillError = `Could not install everywhere. ${state.skill.failed.join(" ")}`;
  } catch (error) {
    if (error instanceof RequestError && error.status === 401 && handleUnauthorized()) return;
    state.skillError = error?.message || "Could not load the skill status.";
  } finally {
    state.skillBusy = false;
    syncControls();
    renderSkillView();
  }
}

function openSkillPage(open) {
  state.skillOpen = open;
  if (open) {
    state.accessOpen = false;
    state.newToken = null;
  }
  const hash = open ? "#skill" : "";
  if (location.hash !== hash) history.pushState(null, "", `${location.pathname}${location.search}${hash}`);
  syncControls();
  if (open) loadSkillPage();
  else render();
}

function skillAccountRow(account) {
  const status = SKILL_STATUS[account.status] ?? SKILL_STATUS.missing;
  const notes = [
    account.folder ? `<code>${escapeHtml(account.folder)}</code>` : "",
    account.removed ? "Removed manually (auto-install skipped)" : "",
    account.typed ? "Type <code>/usage-limits</code> to use it" : "",
    account.unconfirmed ? "Not confirmed that this agent reads the shared folder" : "",
  ].filter(Boolean).join(" · ");
  return `<tr>
    <td class="wrap"><span class="model-cell"><span class="dot" style="--dot-color:${providerColor(account.provider)}"></span>${escapeHtml(account.label)}</span>
      ${notes ? `<span class="skill-note">${notes}</span>` : ""}</td>
    <td class="hide-sm">${escapeHtml(providerLabel(account.provider))}</td>
    <td><span class="skill-status ${status.tone}">${status.text}</span></td>
  </tr>`;
}

function skillMachine(machine, canInstall) {
  if (!machine.accounts) {
    return `<section class="access-card"><div class="section-head"><h2>${escapeHtml(machine.label)}</h2></div>
      <p class="account-empty">This machine has not reported its skill status yet. Update Agent Gauge there and it will appear after the next sync.</p></section>`;
  }
  const ready = machine.accounts.filter((a) => a.status === "installed").length;
  const missing = machine.accounts.filter((a) => a.status === "missing").length;
  const action = !canInstall || !missing ? "" :
    `<button type="button" class="btn-small primary" data-skill-install${state.skillBusy ? " disabled" : ""}>${state.skillBusy ? "Installing…" : `Install on ${plural(missing, "account", "accounts")}`}</button>`;
  return `<section class="access-card">
    <div class="section-head">
      <h2>${escapeHtml(machine.label)}</h2>
      <div class="error-banner-actions">
        <span class="account-meta">${ready} of ${machine.accounts.length} accounts ready${canInstall ? "" : ` · synced ${escapeHtml(ago(machine.updatedAt, Date.now()))}`}</span>
        ${action}
      </div>
    </div>
    ${!canInstall && missing ? `<p class="account-empty">To add it to the missing accounts, run <code>gauge skill install</code> on that machine.</p>` : ""}
    <div class="table-wrap"><table>
      <thead><tr><th>Account</th><th class="hide-sm">Agent</th><th>Status</th></tr></thead>
      <tbody>${machine.accounts.map(skillAccountRow).join("") || '<tr class="empty-row"><td colspan="3">No coding agents found on this machine.</td></tr>'}</tbody>
    </table></div>
  </section>`;
}

function renderSkillView() {
  const host = $("skillView");
  if (!state.skillOpen) return;
  const data = state.skill;
  const copyRow = (text) => `<li><span>${escapeHtml(text)}</span><button type="button" class="link-btn" data-copy="${escapeHtml(text)}">Copy</button></li>`;
  const commands = [
    ["gauge limits", "Every account and what is left"],
    ["gauge limits --available", "Only accounts you can use now"],
    ["gauge best", "Available accounts, soonest reset first"],
    ["gauge skill install", "Install the skill for every account on this machine"],
  ];
  let coverage = "";
  if (data) {
    coverage = data.machines.map((m) => skillMachine(m, data.canInstall)).join("") ||
      '<section class="access-card"><p class="account-empty">No machines have synced yet.</p></section>';
  } else if (state.skillBusy) {
    coverage = '<section class="loading-page" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>Checking your agents…</span></section>';
  }
  host.innerHTML = `
    <header class="skill-intro">
      <h1>Usage limits skill</h1>
      <p>Lets your coding agents check how much quota each account has left before they start work. It can only read limits. New accounts are added automatically while background sync runs.</p>
    </header>
    ${state.skillError ? `<p class="auth-error" role="alert">${escapeHtml(state.skillError)}</p>` : ""}
    ${coverage}
    <div class="skill-guide">
      <section class="access-card">
        <h2>Ask your agent</h2>
        <p class="account-empty">Start a new session after installing, then ask in plain words.</p>
        <ul class="skill-list">${SKILL_PROMPTS.map(copyRow).join("")}</ul>
      </section>
      <section class="access-card">
        <h2>Or run it yourself</h2>
        <p class="account-empty">From a source checkout, replace <code>gauge</code> with <code>node bin/gauge.js</code>.</p>
        <ul class="skill-list">${commands.map(([cmd, about]) => `<li><span><code>${cmd}</code><small>${about}</small></span><button type="button" class="link-btn" data-copy="${cmd}">Copy</button></li>`).join("")}</ul>
      </section>
    </div>`;
}

const alertIcon = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>';
const clockIcon = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';

function renderErrorView() {
  const host = $("errorView");
  if (!host) return;
  const view = activeView();
  if (hasActiveViewData()) {
    host.innerHTML = "";
    return;
  }
  const err = state.error && (state.error.view === view || state.error.view === "global") ? state.error : null;
  if (state.loading && !err) {
    host.innerHTML = `<section class="loading-page" role="status">
      <span class="loading-spinner" aria-hidden="true"></span>
      <span>${view === "limits" ? "Loading provider limits…" : "Loading usage data…"}</span>
    </section>`;
    return;
  }
  if (!err) {
    host.innerHTML = "";
    return;
  }
  const icon = err.code === "timeout" ? clockIcon : alertIcon;
  const badgeClass = err.code === "timeout" ? "error-page-badge warn" : "error-page-badge";
  const countdown = retryCountdownText();
  const switchBtn = view === "usage"
    ? '<button type="button" class="btn-small" data-switch-metric="limits">Open Limits</button>'
    : '<button type="button" class="btn-small" data-switch-metric="cost">Open Usage</button>';
  host.innerHTML = `<section class="error-page" role="alert">
    <span class="${badgeClass}">${icon}</span>
    <h1>${escapeHtml(err.title)}</h1>
    <p class="error-page-message">${escapeHtml(err.message)}</p>
    ${err.detail ? `<p class="error-page-detail">${escapeHtml(err.detail)}</p>` : ""}
    <div class="error-page-meta">
      <span>Last attempt: ${escapeHtml(timeShort.format(new Date(err.at)))}</span>
      ${state.retryAttempt > 1 ? `<span>Attempt ${state.retryAttempt}</span>` : ""}
      <span class="retry-countdown">${escapeHtml(countdown)}</span>
    </div>
    <div class="error-page-actions">
      <button type="button" class="btn-small primary" data-retry${state.loading ? " disabled" : ""}>${state.loading ? "Retrying…" : "Retry now"}</button>
      ${switchBtn}
      ${!state.autoRefresh ? '<button type="button" class="btn-small" data-enable-auto-refresh>Resume auto-refresh</button>' : ""}
    </div>
  </section>`;
}

function renderNotices() {
  const parts = [];
  if (state.connectedNotice) {
    parts.push(`<div class="token-reveal" role="status" style="margin-bottom:20px;flex-direction:row;align-items:center;justify-content:space-between">
      <span><strong>Device connected!</strong> Syncing its first snapshot now — it will appear shortly.</span>
      <button type="button" class="btn-small" data-dismiss-connected>Dismiss</button>
    </div>`);
  }
  const view = activeView();
  const err = state.error && !state.error.dismissed && (state.error.view === view || state.error.view === "global")
    ? state.error
    : null;
  if (err && hasActiveViewData()) {
    const countdown = retryCountdownText();
    parts.push(`<div class="error-banner" role="alert">
      <div class="error-banner-body">
        <span class="error-banner-icon">${err.code === "timeout" ? clockIcon : alertIcon}</span>
        <div class="error-banner-text">
          <span class="error-banner-title">${escapeHtml(err.title)} — ${escapeHtml(err.message)}</span>
          <span class="error-banner-sub">Showing last loaded data · <span class="retry-countdown">${escapeHtml(countdown)}</span></span>
        </div>
      </div>
      <div class="error-banner-actions">
        <button type="button" class="btn-small primary" data-retry${state.loading ? " disabled" : ""}>Retry</button>
        <button type="button" class="btn-small" data-dismiss-error>Dismiss</button>
      </div>
    </div>`);
  }
  if (view === "usage" && state.data) {
    const problems = state.data.sources.filter((source) => source.status !== "ok" && source.message);
    for (const source of problems) {
      parts.push(`<p class="notice">${escapeHtml(source.label)}: ${escapeHtml(source.message)}</p>`);
    }
  }
  $("notices").innerHTML = parts.join("");
}

function render() {
  if (state.data) {
    const { meta } = state.data;
    $("windowLabel").textContent = `${dateTime.format(new Date(meta.sinceMs))} – ${dateTime.format(new Date(meta.untilMs))}`;
    renderUsage();
  }
  if (state.limits !== null) {
    renderLimits();
  }
  syncControls();
  renderNotices();
  renderErrorView();
}

/* ---------- Usage ---------- */

function shadeIndexMap(provider, accounts) {
  const defaultId = provider === "claude" ? "claudeAgent" : provider;
  const sortedIds = accounts.map((a) => a.id).sort((a, b) =>
    a === defaultId ? -1 : b === defaultId ? 1 : a.localeCompare(b),
  );
  return new Map(sortedIds.map((id, index) => [id, index]));
}

function buildChartSeries(providers, metric) {
  const value = (row) => (metric === "tokens" ? row.totalTokens : row.costUsd);
  const series = [];
  for (const row of providers) {
    const accounts = (row.accounts ?? []).filter((a) => a.totalTokens > 0 || a.costUsd > 0);
    if (row.multiAccount && accounts.length > 0) {
      const shades = shadeIndexMap(row.provider, accounts);
      for (const account of [...accounts].sort((a, b) => value(b) - value(a))) {
        series.push({
          key: seriesKey(row.provider, account.id),
          provider: row.provider,
          accountId: account.id,
          label: account.label,
          color: accountColor(row.provider, shades.get(account.id) ?? 0),
        });
      }
    } else {
      series.push({
        key: seriesKey(row.provider, null),
        provider: row.provider,
        accountId: null,
        label: providerLabel(row.provider),
        color: providerColor(row.provider),
      });
    }
  }
  return series;
}

function mergeModelsByName(rawModels, metric) {
  const byModel = new Map();
  for (const row of rawModels ?? []) {
    if (!row || (row.totalTokens <= 0 && row.costUsd <= 0)) continue;
    let entry = byModel.get(row.model);
    if (!entry) {
      entry = {
        model: row.model,
        totalTokens: 0,
        costUsd: 0,
        sessions: 0,
        records: 0,
        unpricedTokens: 0,
        costSource: row.costSource ?? "modelPriced",
      };
      byModel.set(row.model, entry);
    }
    entry.totalTokens += Number(row.totalTokens) || 0;
    entry.costUsd += Number(row.costUsd) || 0;
    entry.sessions += Number(row.sessions) || 0;
    entry.records += Number(row.records) || 0;
    entry.unpricedTokens += Number(row.unpricedTokens) || (row.costSource === "unpriced" ? Number(row.totalTokens) || 0 : 0);
  }
  const merged = [...byModel.values()].map((entry) => ({
    ...entry,
    costSource: entry.totalTokens > 0 && entry.unpricedTokens >= entry.totalTokens
      ? "unpriced"
      : entry.unpricedTokens > 0
        ? "partial"
        : "modelPriced",
  }));
  const value = (row) => (metric === "tokens" ? row.totalTokens : row.costUsd);
  return merged.sort((a, b) => value(b) - value(a) || b.totalTokens - a.totalTokens || a.model.localeCompare(b.model));
}

function buildModelSeries(mergedModels) {
  const top = mergedModels.slice(0, MAX_MODEL_SERIES);
  const rest = mergedModels.slice(MAX_MODEL_SERIES);
  const colorMap = new Map();
  const series = top.map((m, idx) => {
    const color = MODEL_COLORS[idx % MODEL_COLORS.length];
    colorMap.set(m.model, color);
    return {
      key: modelSeriesKey(m.model),
      kind: "model",
      model: m.model,
      label: m.model,
      color,
      row: m,
    };
  });
  if (rest.length > 0) {
    const otherNames = new Set();
    const otherRow = {
      model: `Other (${rest.length} models)`,
      totalTokens: 0,
      costUsd: 0,
      sessions: 0,
      records: 0,
      unpricedTokens: 0,
    };
    for (const m of rest) {
      otherNames.add(m.model);
      colorMap.set(m.model, OTHER_MODEL_COLOR);
      otherRow.totalTokens += m.totalTokens;
      otherRow.costUsd += m.costUsd;
      otherRow.sessions += m.sessions;
      otherRow.records += m.records;
      otherRow.unpricedTokens += m.unpricedTokens;
    }
    otherRow.costSource = otherRow.totalTokens > 0 && otherRow.unpricedTokens >= otherRow.totalTokens
      ? "unpriced"
      : "modelPriced";
    series.push({
      key: OTHER_MODEL_KEY,
      kind: "model",
      model: null,
      otherModels: otherNames,
      label: otherRow.model,
      color: OTHER_MODEL_COLOR,
      row: otherRow,
    });
  }
  return { series, colorMap };
}

function renderUsage() {
  const data = state.data;
  if (!data) return;
  const metric = state.metric === "tokens" ? "tokens" : "cost";
  const byModel = state.groupBy === "model";
  const value = (row) => (metric === "tokens" ? row.totalTokens : row.costUsd);
  const summary = data.summary;
  const providers = data.providers.filter((row) => row.totalTokens > 0 || row.costUsd > 0).sort((a, b) => value(b) - value(a));
  const mergedModels = byModel ? mergeModelsByName(data.models, metric) : [];
  const totalCost = byModel
    ? mergedModels.reduce((sum, row) => sum + row.costUsd, 0)
    : providers.reduce((sum, row) => sum + row.costUsd, 0);
  const totalTokens = byModel
    ? mergedModels.reduce((sum, row) => sum + row.totalTokens, 0)
    : providers.reduce((sum, row) => sum + row.totalTokens, 0);
  const unpricedShare = summary.totalTokens > 0 ? summary.unpricedTokens / summary.totalTokens : 0;
  const { hourly, periods } = periodsFor(data.meta);

  let chartSeries;
  let visibleSeries;
  let overviewRows;
  let modelColorMap = null;

  if (byModel) {
    const built = buildModelSeries(mergedModels);
    chartSeries = built.series;
    modelColorMap = built.colorMap;
    visibleSeries = chartSeries.filter((item) => !isModelSeriesHidden(item.key));
    overviewRows = chartSeries.map((item) => {
      const row = item.row;
      const visible = !isModelSeriesHidden(item.key);
      const share = metric === "cost" ? (totalCost > 0 ? row.costUsd / totalCost : 0) : (totalTokens > 0 ? row.totalTokens / totalTokens : 0);
      const sub = metric === "cost"
        ? `${formatPercent(share)} of cost · ${formatTokens(row.totalTokens)} tokens`
        : `${formatPercent(share)} of tokens · ${formatUsd(row.costUsd)}`;
      const amountText = metric === "cost"
        ? (row.costSource === "unpriced" ? "Unpriced" : formatUsd(row.costUsd))
        : formatTokens(row.totalTokens);
      const amount = metric === "cost" && row.costSource === "unpriced"
        ? '<span class="muted">Unpriced</span>'
        : escapeHtml(amountText);
      return `<div class="provider${visible ? "" : " off"}">
        <div class="provider-row">
          <button type="button" class="provider-toggle" data-toggle-series="${escapeHtml(item.key)}" aria-pressed="${visible}" aria-label="${escapeHtml(`${item.label}, ${amountText}, ${visible ? "shown" : "hidden"} on chart`)}" title="Toggle ${escapeHtml(item.label)} on chart">
            <span class="pr-line">
              <span class="pr-name"><span class="dot${visible ? "" : " off"}" style="--dot-color:${item.color}"></span>
                <span class="truncate">${escapeHtml(item.label)}</span>
                <span class="sessions figure">${plural(row.sessions, "session", "sessions")}</span></span>
              <span class="pr-val figure">${amount}</span>
            </span>
            <span class="provider-sub figure">${sub}</span>
          </button>
          <button type="button" class="solo-btn" data-solo-series="${escapeHtml(item.key)}" aria-label="Show only ${escapeHtml(item.label)}" title="Show only ${escapeHtml(item.label)}">Only</button>
        </div>
      </div>`;
    }).join("");
  } else {
    chartSeries = buildChartSeries(providers, metric);
    visibleSeries = chartSeries.filter((item) => !isSeriesHidden(item.provider, item.accountId));
    overviewRows = providers.map((row) => {
      const share = metric === "cost" ? (totalCost > 0 ? row.costUsd / totalCost : 0) : (totalTokens > 0 ? row.totalTokens / totalTokens : 0);
      const sub = metric === "cost"
        ? `${formatPercent(share)} of cost · ${formatTokens(row.totalTokens)} tokens`
        : `${formatPercent(share)} of tokens · ${formatUsd(row.costUsd)}`;
      const accounts = (row.accounts ?? []).filter((a) => a.totalTokens > 0 || a.costUsd > 0);
      const isMulti = row.multiAccount && accounts.length > 0;
      const baseColor = providerColor(row.provider);
      const label = providerLabel(row.provider);
      const amountText = metric === "cost"
        ? (row.costSource === "unpriced" ? "Unpriced" : formatUsd(row.costUsd))
        : formatTokens(row.totalTokens);
      const amount = metric === "cost" && row.costSource === "unpriced"
        ? '<span class="muted">Unpriced</span>'
        : escapeHtml(amountText);

      if (!isMulti) {
        const key = seriesKey(row.provider, null);
        const visible = !isSeriesHidden(row.provider, null);
        return `<div class="provider${visible ? "" : " off"}">
          <div class="provider-row">
            <button type="button" class="provider-toggle" data-toggle-series="${escapeHtml(key)}" aria-pressed="${visible}" aria-label="${escapeHtml(`${label}, ${amountText}, ${visible ? "shown" : "hidden"} on chart`)}" title="Toggle ${escapeHtml(label)} on chart">
              <span class="pr-line">
                <span class="pr-name"><span class="dot${visible ? "" : " off"}" style="--dot-color:${baseColor}"></span>
                  <span class="truncate">${escapeHtml(label)}</span>
                  <span class="sessions figure">${plural(row.sessions, "session", "sessions")}</span></span>
                <span class="pr-val figure">${amount}</span>
              </span>
              <span class="provider-sub figure">${sub}</span>
            </button>
            <button type="button" class="solo-btn" data-solo-series="${escapeHtml(key)}" aria-label="Show only ${escapeHtml(label)}" title="Show only ${escapeHtml(label)}">Only</button>
          </div>
        </div>`;
      }

      const shades = shadeIndexMap(row.provider, accounts);
      const sortedAccounts = [...accounts].sort((a, b) => value(b) - value(a));
      const visibleAccountCount = sortedAccounts.filter((a) => !isSeriesHidden(row.provider, a.id)).length;
      const parentState = visibleAccountCount === 0 ? "off" : visibleAccountCount < sortedAccounts.length ? "partial" : "on";
      const parentPressed = parentState === "partial" ? "mixed" : String(parentState === "on");

      const nestedRows = sortedAccounts.map((account) => {
        const key = seriesKey(row.provider, account.id);
        const visible = !isSeriesHidden(row.provider, account.id);
        const shade = accountColor(row.provider, shades.get(account.id) ?? 0);
        const accShare = metric === "cost"
          ? (totalCost > 0 ? account.costUsd / totalCost : 0)
          : (totalTokens > 0 ? account.totalTokens / totalTokens : 0);
        const accAmountText = metric === "cost"
          ? (account.costSource === "unpriced" ? "Unpriced" : formatUsd(account.costUsd))
          : formatTokens(account.totalTokens);
        const accAmount = metric === "cost" && account.costSource === "unpriced"
          ? '<span class="muted">Unpriced</span>'
          : escapeHtml(accAmountText);
        return `<div class="provider-row nested-row${visible ? "" : " off"}">
          <button type="button" class="provider-toggle nested-toggle" data-toggle-series="${escapeHtml(key)}" aria-pressed="${visible}" aria-label="${escapeHtml(`${account.label}, ${accAmountText}, ${visible ? "shown" : "hidden"} on chart`)}" title="Toggle ${escapeHtml(account.label)} on chart">
            <span class="pr-line">
              <span class="pr-name"><span class="dot sm${visible ? "" : " off"}" style="--dot-color:${shade}"></span>
                <span class="truncate">${escapeHtml(account.label)}</span>
                <span class="sessions figure">${formatPercent(accShare)}</span></span>
              <span class="pr-val figure">${accAmount}</span>
            </span>
          </button>
          <button type="button" class="solo-btn" data-solo-series="${escapeHtml(key)}" aria-label="Show only ${escapeHtml(account.label)}" title="Show only ${escapeHtml(account.label)}">Only</button>
        </div>`;
      }).join("");

      return `<div class="provider provider-group${parentState === "off" ? " off" : ""}">
        <div class="provider-row">
          <button type="button" class="provider-toggle" data-toggle-provider="${escapeHtml(row.provider)}" aria-pressed="${parentPressed}" aria-label="${escapeHtml(`${label}, ${amountText}, ${parentState === "on" ? "all accounts shown" : parentState === "partial" ? "some accounts shown" : "hidden"} on chart`)}" title="Toggle all ${escapeHtml(label)} accounts on chart">
            <span class="pr-line">
              <span class="pr-name"><span class="dot ${parentState === "off" ? "off" : parentState === "partial" ? "partial" : ""}" style="--dot-color:${baseColor}"></span>
                <span class="truncate">${escapeHtml(label)}</span>
                <span class="sessions figure">${plural(row.sessions, "session", "sessions")}</span></span>
              <span class="pr-val figure">${amount}</span>
            </span>
            <span class="provider-sub figure">${sub}</span>
          </button>
          <button type="button" class="solo-btn" data-solo-provider="${escapeHtml(row.provider)}" aria-label="Show only ${escapeHtml(label)}" title="Show only ${escapeHtml(label)}">Only</button>
        </div>
        <div class="provider-accounts">${nestedRows}</div>
      </div>`;
    }).join("");
  }

  const hiddenCount = chartSeries.length - visibleSeries.length;
  const unpricedInfo = metric === "cost" && unpricedShare > 0
    ? `<span class="info" data-tip="API estimate excludes ${escapeHtml(formatPercent(unpricedShare))} unpriced tokens.">${infoIcon}</span>`
    : "";

  const chartTitle = hourly ? (metric === "tokens" ? "Hourly processed tokens" : "Hourly cost") : (metric === "tokens" ? "Daily processed tokens" : "Daily cost");
  const chartFilterMeta = hiddenCount > 0
    ? `<span class="chart-filter-meta">Showing ${visibleSeries.length} of ${chartSeries.length} · <button type="button" class="link-btn" data-show-all-series>Show all</button></span>`
    : chartSeries.length > 1
      ? `<span class="chart-filter-meta muted">Click ${byModel ? "models" : "providers"} to filter</span>`
      : "";
  const totals = summary.totals;
  const shares = metric === "tokens"
    ? shareBar("Tokens by type", [
        ["Input", totals.uncachedInputTokens, TYPE_COLORS.input],
        ["Cache read", totals.cachedInputTokens, TYPE_COLORS.cacheRead],
        ["Cache write", totals.cacheCreationTokens, TYPE_COLORS.cacheWrite],
        ["Output", totals.outputTokens, TYPE_COLORS.output],
      ], formatTokens)
    : shareBar("Cost by type", [
        ["Input", summary.categoryCostUsd.input, TYPE_COLORS.input],
        ["Cache read", summary.categoryCostUsd.cacheRead, TYPE_COLORS.cacheRead],
        ["Cache write", summary.categoryCostUsd.cacheWrite, TYPE_COLORS.cacheWrite],
        ["Output", summary.categoryCostUsd.output, TYPE_COLORS.output],
      ], formatUsd);

  $("usageView").innerHTML = `
    <section class="overview">
      <div class="overview-left">
        <div class="overview-head">
          <div class="headline">
            <p class="headline-value figure">${metric === "cost" ? formatUsd(summary.costUsd) : formatTokens(summary.totalTokens)}</p>
            <p class="headline-sub"><span><span class="figure">${plural(summary.sessions, "session", "sessions")}</span>${metric === "cost" ? " · API estimate" : ""}</span>${unpricedInfo}</p>
          </div>
          <div class="segmented" role="group" aria-label="Group usage by">
            <button type="button" data-group-by="provider" aria-pressed="${!byModel}">Providers</button>
            <button type="button" data-group-by="model" aria-pressed="${byModel}">Models</button>
          </div>
        </div>
        ${overviewRows || '<p class="muted">No activity in this window.</p>'}
      </div>
      <div class="chart-col">
        <div class="chart-head">
          <h2>${chartTitle}</h2>
          ${chartFilterMeta}
        </div>
        <div id="chart"></div>
      </div>
    </section>

    <section class="section">
      <h2>Totals</h2>
      <dl class="metrics">
        ${metricCell("Processed tokens", formatTokens(summary.totalTokens))}
        ${metricCell("Cached input", formatTokens(totals.cachedInputTokens))}
        ${metricCell("Uncached input", formatTokens(totals.uncachedInputTokens))}
        ${metricCell("Output", formatTokens(totals.outputTokens))}
        ${metricCell("Cache savings", formatUsd(summary.cacheSavingsUsd))}
      </dl>
    </section>

    ${summary.totalTokens > 0 ? `<section class="shares figure">${shares}</section>` : ""}

    <section class="section section-gap-3">
      <div class="section-head">
        <h2>Breakdown</h2>
        <div class="segmented" role="group" aria-label="Usage breakdown">
          <button type="button" data-breakdown="model" aria-pressed="${state.breakdown === "model"}">Model</button>
          <button type="button" data-breakdown="time" aria-pressed="${state.breakdown === "time"}">${hourly ? "Hour" : "Day"}</button>
        </div>
      </div>
      <div class="table-wrap">${state.breakdown === "model"
        ? modelTable(metric, { byModel, mergedModels, modelColorMap })
        : (byModel ? modelTimeTable(chartSeries, periods, hourly, metric) : timeTable(providers, periods, hourly))}</div>
    </section>

    ${footnote()}
  `;
  renderChart(visibleSeries, chartSeries.length, periods, hourly, metric, { byModel });
}

const metricCell = (label, value) => `<div class="metric"><dt>${label}</dt><dd class="figure">${value}</dd></div>`;

function shareBar(label, segments, format) {
  const visible = segments.filter(([, value]) => value > 0);
  const total = visible.reduce((sum, [, value]) => sum + value, 0);
  if (total <= 0) return "";
  return `<div class="share">
    <h3>${label}</h3>
    <div class="share-bar" aria-hidden="true">${visible.map(([name, value, color]) =>
      `<div style="flex:${value} 1 0;background:${color}" data-tip="${escapeHtml(`${name} · ${format(value)} · ${formatPercent(value / total)}`)}"></div>`).join("")}</div>
    <ul class="share-legend" aria-label="${label}">${visible.map(([name, value, color]) =>
      `<li><span class="swatch" style="background:${color}"></span><span class="muted">${name}</span> <span class="tabular">${format(value)}</span></li>`).join("")}</ul>
  </div>`;
}

function modelTable(metric, { byModel = false, mergedModels = null, modelColorMap = null } = {}) {
  const models = byModel
    ? (mergedModels ?? mergeModelsByName(state.data.models, metric))
    : [...state.data.models].sort((a, b) => (metric === "tokens" ? b.totalTokens - a.totalTokens : b.costUsd - a.costUsd || b.totalTokens - a.totalTokens));
  const field = (model) => (metric === "tokens" ? model.totalTokens : model.costUsd);
  const peak = models.reduce((max, model) => Math.max(max, field(model)), 0);
  const total = models.reduce((sum, model) => sum + field(model), 0);
  const rows = models.map((model, index) => {
    const v = field(model);
    const color = byModel ? (modelColorMap?.get(model.model) ?? OTHER_MODEL_COLOR) : providerColor(model.provider);
    const dotTitle = byModel ? "" : ` title="${escapeHtml(providerLabel(model.provider))}"`;
    const bar = v > 0 && peak > 0
      ? `<div class="mini-bar figure"><div style="width:max(0.5rem, ${(v / peak) * 100}%);background:${color}"></div></div>`
      : "";
    const unpriced = model.costSource === "unpriced" && model.totalTokens > 0;
    return `<tr>
      <td style="font-size:12px">${index + 1}</td>
      <td class="left wrap" style="width:100%"><div class="model-cell"><span class="dot" style="background:${color}"${dotTitle}></span>${escapeHtml(model.model)}</div>${bar}</td>
      <td class="fg figure">${unpriced ? '<span class="muted">Unpriced</span>' : formatUsd(model.costUsd)}</td>
      <td class="hide-sm figure">${total > 0 && !(metric === "cost" && unpriced) ? formatPercent(v / total) : ""}</td>
      <td class="figure">${formatTokens(model.totalTokens)}</td>
    </tr>`;
  }).join("");
  return `<table>
    <thead><tr><th>#</th><th class="left" style="width:100%">Model</th><th>Cost</th><th class="hide-sm">Share</th><th>Tokens</th></tr></thead>
    <tbody>${rows || '<tr class="empty-row"><td colspan="5">No activity in this window.</td></tr>'}</tbody>
  </table>`;
}

function modelTimeTable(chartSeries, periods, hourly, metric) {
  const modelTrend = state.data.modelTrend ?? [];
  if (modelTrend.length === 0) {
    return '<table><tbody><tr class="empty-row"><td>Model history will appear after the next sync.</td></tr></tbody></table>';
  }
  const cols = chartSeries.slice(0, 6);
  const colModels = new Set(cols.filter((c) => c.model).map((c) => c.model));
  const hasOtherCol = chartSeries.length > cols.length || cols.some((c) => c.otherModels);
  const displayCols = cols.filter((c) => c.model);
  if (hasOtherCol) displayCols.push({ key: OTHER_MODEL_KEY, label: "Other", other: true });

  const byPeriod = new Map();
  for (const pt of modelTrend) {
    const entry = byPeriod.get(pt.bucket) ?? { cost: 0, tokens: 0, byCol: new Map() };
    entry.cost += Number(pt.costUsd) || 0;
    entry.tokens += Number(pt.tokens) || 0;
    const colKey = colModels.has(pt.model) ? pt.model : OTHER_MODEL_KEY;
    const prev = entry.byCol.get(colKey) ?? { cost: 0, tokens: 0 };
    prev.cost += Number(pt.costUsd) || 0;
    prev.tokens += Number(pt.tokens) || 0;
    entry.byCol.set(colKey, prev);
    byPeriod.set(pt.bucket, entry);
  }
  const list = periods.filter((period) => byPeriod.has(period)).reverse();
  const fmt = metric === "tokens" ? formatTokens : formatUsd;
  const rows = list.map((period) => {
    const entry = byPeriod.get(period);
    return `<tr>
      <td class="fg">${formatPeriod(period, hourly)}</td>
      ${displayCols.map((col) => {
        const cell = entry.byCol.get(col.other ? OTHER_MODEL_KEY : col.model);
        return `<td class="figure">${fmt(cell ? (metric === "tokens" ? cell.tokens : cell.cost) : 0)}</td>`;
      }).join("")}
      <td class="fg figure">${formatUsd(entry.cost)}</td>
      <td class="figure">${formatTokens(entry.tokens)}</td>
    </tr>`;
  }).join("");
  return `<table>
    <colgroup><col style="width:28%"></colgroup>
    <thead><tr><th>${hourly ? "Hour" : "Day"}</th>${displayCols.map((col) => `<th>${escapeHtml(col.label)}</th>`).join("")}<th>Total</th><th>Tokens</th></tr></thead>
    <tbody>${rows || `<tr class="empty-row"><td colspan="${displayCols.length + 3}">No activity in this window.</td></tr>`}</tbody>
  </table>`;
}

function timeTable(providers, periods, hourly) {
  const byPeriod = new Map();
  for (const point of state.data.trend) {
    const entry = byPeriod.get(point.bucket) ?? { cost: 0, tokens: 0, byProvider: new Map() };
    entry.cost += point.costUsd;
    entry.tokens += point.tokens;
    entry.byProvider.set(point.provider, point.costUsd);
    byPeriod.set(point.bucket, entry);
  }
  const list = periods.filter((period) => byPeriod.has(period)).reverse();
  const rows = list.map((period) => {
    const entry = byPeriod.get(period);
    return `<tr>
      <td class="fg">${formatPeriod(period, hourly)}</td>
      ${providers.map((row) => `<td class="figure">${formatUsd(entry.byProvider.get(row.provider) ?? 0)}</td>`).join("")}
      <td class="fg figure">${formatUsd(entry.cost)}</td>
      <td class="figure">${formatTokens(entry.tokens)}</td>
    </tr>`;
  }).join("");
  return `<table>
    <colgroup><col style="width:40%"></colgroup>
    <thead><tr><th>${hourly ? "Hour" : "Day"}</th>${providers.map((row) => `<th>${escapeHtml(providerLabel(row.provider))}</th>`).join("")}<th>Total</th><th>Tokens</th></tr></thead>
    <tbody>${rows || `<tr class="empty-row"><td colspan="${providers.length + 3}">No activity in this window.</td></tr>`}</tbody>
  </table>`;
}

function footnote() {
  const { sources, meta } = state.data;
  const parts = sources.map((source) => {
    const size = source.files !== undefined ? plural(source.files, "file", "files") : plural(source.records ?? 0, "record", "records");
    const status = source.status === "ok" ? "" : ` <span class="src-error">(${escapeHtml(source.status)})</span>`;
    return `${escapeHtml(source.label)} · ${size}${status}`;
  });
  const pricing = meta.pricingFetchedAt ? `Prices from T3's rate table, fetched ${dateTime.format(new Date(meta.pricingFetchedAt))}. Kimi Code is priced at Moonshot API rates.` : "No cached rate table found.";
  return `<div class="footnote"><span>Sources: ${parts.join(" &nbsp;·&nbsp; ")}</span><span>${pricing} Costs are API estimates, not your subscription bill.</span></div>`;
}

/* ---------- Chart (layered monotone lines, as in T3's UsageProviderChart) ---------- */

const VIEW_WIDTH = 960;
const VIEW_HEIGHT = 260;
const PLOT_TOP = 8;
const TICK_COUNT = 4;

function niceScale(peak) {
  if (peak <= 0) return { max: TICK_COUNT, ticks: [0, 1, 2, 3, 4] };
  const raw = peak / TICK_COUNT;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * magnitude).find((n) => n >= raw);
  return { max: step * TICK_COUNT, ticks: Array.from({ length: TICK_COUNT + 1 }, (_, i) => i * step) };
}

// Fritsch-Carlson monotone Hermite cubic segments in value space (y >= 0).
// Every Bernstein control point stays >= 0, so summing individual non-negative series'
// Bezier control points produces stacked curves that are mathematically guaranteed never to cross.
function monotoneValueSegments(xs, ys) {
  const n = ys.length;
  if (n < 2) return [];
  const slopes = [];
  for (let i = 0; i < n - 1; i++) slopes.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const tangents = [slopes[0]];
  for (let i = 1; i < n - 1; i++) tangents.push(slopes[i - 1] * slopes[i] <= 0 ? 0 : (slopes[i - 1] + slopes[i]) / 2);
  tangents.push(slopes[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (slopes[i] === 0) { tangents[i] = 0; tangents[i + 1] = 0; continue; }
    const a = tangents[i] / slopes[i];
    const b = tangents[i + 1] / slopes[i];
    const h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); tangents[i] = t * a * slopes[i]; tangents[i + 1] = t * b * slopes[i]; }
  }
  const segments = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = (xs[i + 1] - xs[i]) / 3;
    segments.push({
      x0: xs[i],
      y0: ys[i],
      c1x: xs[i] + dx,
      c1y: ys[i] + tangents[i] * dx,
      c2x: xs[i + 1] - dx,
      c2y: ys[i + 1] - tangents[i + 1] * dx,
      x1: xs[i + 1],
      y1: ys[i + 1],
    });
  }
  return segments;
}

function addValueSegments(base, delta) {
  return base.map((b, i) => ({
    x0: b.x0,
    y0: b.y0 + delta[i].y0,
    c1x: b.c1x,
    c1y: b.c1y + delta[i].c1y,
    c2x: b.c2x,
    c2y: b.c2y + delta[i].c2y,
    x1: b.x1,
    y1: b.y1 + delta[i].y1,
  }));
}

function forwardPath(points, segments) {
  if (points.length === 0) return "";
  if (points.length === 1) {
    const x = points[0].x;
    const y = points[0].y;
    return `M${(x - 12).toFixed(2)},${y.toFixed(2)} L${(x + 12).toFixed(2)},${y.toFixed(2)}`;
  }
  let path = `M${points[0].x.toFixed(2)},${points[0].y.toFixed(2)}`;
  for (const s of segments) {
    path += ` C${s.c1.x.toFixed(2)},${s.c1.y.toFixed(2)} ${s.c2.x.toFixed(2)},${s.c2.y.toFixed(2)} ${s.p1.x.toFixed(2)},${s.p1.y.toFixed(2)}`;
  }
  return path;
}

function bandPath(topPoints, topSegments, bottomPoints, bottomSegments) {
  if (topPoints.length === 0) return "";
  if (topPoints.length === 1) {
    const x = topPoints[0].x;
    const w = 12;
    return `M${(x - w).toFixed(2)},${topPoints[0].y.toFixed(2)} L${(x + w).toFixed(2)},${topPoints[0].y.toFixed(2)} L${(x + w).toFixed(2)},${bottomPoints[0].y.toFixed(2)} L${(x - w).toFixed(2)},${bottomPoints[0].y.toFixed(2)} Z`;
  }
  let path = forwardPath(topPoints, topSegments);
  const lastBottom = bottomPoints.at(-1);
  path += ` L${lastBottom.x.toFixed(2)},${lastBottom.y.toFixed(2)}`;
  for (let i = bottomSegments.length - 1; i >= 0; i--) {
    const s = bottomSegments[i];
    path += ` C${s.c2.x.toFixed(2)},${s.c2.y.toFixed(2)} ${s.c1.x.toFixed(2)},${s.c1.y.toFixed(2)} ${s.p0.x.toFixed(2)},${s.p0.y.toFixed(2)}`;
  }
  return `${path} Z`;
}

function renderChart(visibleSeries, totalSeriesCount, periods, hourly, metric, { byModel = false } = {}) {
  const host = $("chart");
  if (totalSeriesCount === 0 || periods.length === 0) {
    host.innerHTML = '<div class="chart-empty">No activity in this window.</div>';
    return;
  }
  if (visibleSeries.length === 0) {
    host.innerHTML = `<div class="chart-empty">No ${byModel ? "models" : "providers"} selected. Click a ${byModel ? "model" : "provider"} to show it on the chart.</div>`;
    return;
  }
  const modelTrendPoints = state.data.modelTrend ?? [];
  if (byModel && modelTrendPoints.length === 0) {
    host.innerHTML = '<div class="chart-empty">Model trend will appear after the next sync.</div>';
    return;
  }
  const byProviderKey = new Map(state.data.trend.map((point) => [`${point.bucket}\0${point.provider}`, point]));
  const byAccountKey = new Map((state.data.accountTrend ?? []).map((point) => [`${point.bucket}\0${point.provider}\0${point.accountId}`, point]));
  const byModelKey = new Map();
  if (byModel) {
    for (const point of modelTrendPoints) {
      const k = `${point.bucket}\0${point.model}`;
      const existing = byModelKey.get(k) ?? { tokens: 0, costUsd: 0 };
      existing.tokens += Number(point.tokens) || 0;
      existing.costUsd += Number(point.costUsd) || 0;
      byModelKey.set(k, existing);
    }
  }
  const valueAt = (period, item) => {
    if (byModel) {
      if (item.otherModels) {
        let sum = 0;
        for (const name of item.otherModels) {
          const point = byModelKey.get(`${period}\0${name}`);
          if (point) sum += metric === "tokens" ? point.tokens : point.costUsd;
        }
        return sum;
      }
      const point = byModelKey.get(`${period}\0${item.model}`);
      return point ? (metric === "tokens" ? point.tokens : point.costUsd) : 0;
    }
    const point = item.accountId
      ? byAccountKey.get(`${period}\0${item.provider}\0${item.accountId}`)
      : byProviderKey.get(`${period}\0${item.provider}`);
    return point ? (metric === "tokens" ? point.tokens : point.costUsd) : 0;
  };

  // In provider view, group visible series by provider so multi-account providers render as nested
  // stacked bands. In model view, each model is its own top-level curve (no provider/account grouping).
  const groups = [];
  if (byModel) {
    for (const item of visibleSeries) {
      groups.push({
        provider: item.key,
        label: item.label,
        color: item.color,
        items: [item],
      });
    }
  } else {
    const groupByProvider = new Map();
    for (const item of visibleSeries) {
      let group = groupByProvider.get(item.provider);
      if (!group) {
        group = {
          provider: item.provider,
          label: providerLabel(item.provider),
          color: providerColor(item.provider),
          items: [],
        };
        groupByProvider.set(item.provider, group);
        groups.push(group);
      }
      group.items.push(item);
    }
  }

  const stepX = periods.length > 1 ? VIEW_WIDTH / (periods.length - 1) : 0;
  const toX = (index) => (periods.length > 1 ? index * stepX : VIEW_WIDTH / 2);
  const xs = periods.map((_, index) => toX(index));
  const zeroSegments = monotoneValueSegments(xs, periods.map(() => 0));

  // Build additive value-space curves first so peak scaling covers both knots and stacked Bezier hulls.
  let peak = 0;
  const computedGroups = groups.map((group) => {
    let cumValues = periods.map(() => 0);
    let cumSegments = zeroSegments;
    const layers = group.items.map((item) => {
      const seriesValues = periods.map((period) => Math.max(0, valueAt(period, item)));
      const deltaSegments = monotoneValueSegments(xs, seriesValues);
      const bottomValues = cumValues;
      const bottomSegments = cumSegments;
      cumValues = cumValues.map((v, idx) => v + seriesValues[idx]);
      cumSegments = addValueSegments(cumSegments, deltaSegments);
      return { item, bottomValues, bottomSegments, topValues: cumValues, topSegments: cumSegments };
    });
    for (const v of cumValues) if (v > peak) peak = v;
    for (const s of cumSegments) {
      if (s.c1y > peak) peak = s.c1y;
      if (s.c2y > peak) peak = s.c2y;
    }
    return { group, layers, outerValues: cumValues, outerSegments: cumSegments };
  });

  const scale = niceScale(peak);
  const toY = (value) => VIEW_HEIGHT - (value / scale.max) * (VIEW_HEIGHT - PLOT_TOP);
  const toScreenPoints = (values) => values.map((v, idx) => ({ x: xs[idx], y: toY(v) }));
  const toScreenSegments = (segments) => segments.map((s) => ({
    p0: { x: s.x0, y: toY(s.y0) },
    c1: { x: s.c1x, y: toY(s.c1y) },
    c2: { x: s.c2x, y: toY(s.c2y) },
    p1: { x: s.x1, y: toY(s.y1) },
  }));
  const format = metric === "tokens" ? formatTokens : formatUsd;
  const axisFormat = metric === "tokens" ? formatTokens : (value) => (value >= 10 ? usdWhole.format(value) : formatUsd(value));

  const grid = scale.ticks.map((tick) => `<line x1="0" x2="${VIEW_WIDTH}" y1="${toY(tick)}" y2="${toY(tick)}" stroke="var(--border)" stroke-width="1" vector-effect="non-scaling-stroke"/>`).join("");

  const areaPaths = [];
  const innerLinePaths = [];
  const outerLinePaths = [];

  for (const { group, layers, outerValues, outerSegments } of computedGroups) {
    const isNested = layers.length > 1;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const topPts = toScreenPoints(layer.topValues);
      const topSegs = toScreenSegments(layer.topSegments);
      const botPts = toScreenPoints(layer.bottomValues);
      const botSegs = toScreenSegments(layer.bottomSegments);
      const area = bandPath(topPts, topSegs, botPts, botSegs);
      areaPaths.push(`<path d="${area}" fill="${layer.item.color}" fill-opacity="${isNested ? "0.34" : "0.14"}"/>`);
      if (isNested && i < layers.length - 1) {
        const innerLine = forwardPath(topPts, topSegs);
        innerLinePaths.push(`<path d="${innerLine}" fill="none" stroke="${layer.item.color}" stroke-width="1" stroke-opacity="0.6" vector-effect="non-scaling-stroke"/>`);
      }
    }
    const outerColor = isNested ? group.color : layers[0].item.color;
    const outerLine = forwardPath(toScreenPoints(outerValues), toScreenSegments(outerSegments));
    outerLinePaths.push(`<path d="${outerLine}" fill="none" stroke="${outerColor}" stroke-width="2" vector-effect="non-scaling-stroke"/>`);
  }

  const yLabels = scale.ticks.map((tick) => `<span style="top:${(toY(tick) / VIEW_HEIGHT) * 100}%">${tick === 0 ? "0" : escapeHtml(axisFormat(tick))}</span>`).join("");
  const mid = periods[Math.floor(periods.length / 2)];
  const hiddenCount = totalSeriesCount - visibleSeries.length;

  host.innerHTML = `<div class="chart">
    <div class="chart-row">
      <div class="y-axis" aria-hidden="true">${yLabels}</div>
      <div class="plot" role="img" aria-label="${escapeHtml(`${hourly ? "Hourly" : "Daily"} ${metric === "tokens" ? "tokens" : "cost"} by ${byModel ? "model" : "provider"}`)}">
        <svg viewBox="0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}" preserveAspectRatio="none">
          ${grid}${areaPaths.join("")}${innerLinePaths.join("")}${outerLinePaths.join("")}
          <line id="guide" x1="0" x2="0" y1="${PLOT_TOP}" y2="${VIEW_HEIGHT}" stroke="var(--muted-foreground)" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke" visibility="hidden"/>
        </svg>
      </div>
    </div>
    <div class="x-axis" aria-hidden="true"><span>${formatPeriod(periods[0], hourly)}</span><span>${formatPeriod(mid, hourly)}</span><span>${formatPeriod(periods.at(-1), hourly)}</span></div>
  </div>`;

  const plot = host.querySelector(".plot");
  const guide = host.querySelector("#guide");
  plot.addEventListener("pointermove", (event) => {
    const bounds = plot.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    const index = periods.length > 1 ? Math.round(ratio * (periods.length - 1)) : 0;
    const period = periods[index];
    const x = toX(index);
    guide.setAttribute("x1", x);
    guide.setAttribute("x2", x);
    guide.setAttribute("visibility", "visible");
    const groupRows = groups
      .map((group) => {
        // List nested children top-band first so tooltip order always matches the visual stack.
        const children = [...group.items].reverse().map((item) => ({ item, value: valueAt(period, item) }));
        const total = children.reduce((sum, c) => sum + c.value, 0);
        return { group, children, total };
      })
      .sort((a, b) => b.total - a.total);
    const grandTotal = groupRows.reduce((sum, row) => sum + row.total, 0);
    const rowsHtml = groupRows.map(({ group, children, total }) => {
      if (children.length === 1) {
        const only = children[0];
        return `<div class="tt-row"><span><span class="dot" style="background:${only.item.color}"></span>${escapeHtml(only.item.label)}</span><span class="tt-value">${escapeHtml(format(only.value))}</span></div>`;
      }
      const nestedHtml = children.map(({ item, value }) =>
        `<div class="tt-row tt-nested"><span><span class="dot sm" style="background:${item.color}"></span>${escapeHtml(item.label)}</span><span class="tt-value">${escapeHtml(format(value))}</span></div>`,
      ).join("");
      return `<div class="tt-row"><span><span class="dot" style="background:${group.color}"></span>${escapeHtml(group.label)}</span><span class="tt-value">${escapeHtml(format(total))}</span></div>${nestedHtml}`;
    }).join("");
    showTooltip(`<div class="tt-title">${escapeHtml(formatPeriod(period, hourly))}</div>
      ${rowsHtml}
      <div class="tt-row tt-total"><span>${hiddenCount > 0 ? "Visible total" : "Total"}</span><span class="tt-value">${escapeHtml(format(grandTotal))}</span></div>`,
      bounds.left + (x / VIEW_WIDTH) * bounds.width, bounds.top);
  });
  plot.addEventListener("pointerleave", () => {
    guide.setAttribute("visibility", "hidden");
    hideTooltip();
  });
}

/* ---------- Limits (mirrors T3's LimitWindows: % left, pace mark, resets in) ---------- */

const PACE = {
  over: { label: "Over pace: at this rate you'll run out before the window resets", icon: '<path d="m22 7-8.5 8.5-5-5L2 17"/><path d="M16 7h6v6"/>' },
  on: { label: "On pace with the window", icon: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>' },
  under: { label: "Under pace: headroom left for the rest of the window", icon: '<path d="m22 17-8.5-8.5-5 5L2 7"/><path d="M16 17h6v-6"/>' },
};

function windowTiming(window, now) {
  if (!window.resetsAt || !window.windowDurationMins) return null;
  const durationMs = window.windowDurationMins * 60000;
  const left = Date.parse(window.resetsAt) - now;
  if (!Number.isFinite(left)) return null;
  return Math.min(100, Math.max(0, Math.round((left / durationMs) * 100)));
}

function paceOf(window, timeLeft) {
  if (timeLeft === null) return null;
  const elapsed = 100 - timeLeft;
  if (elapsed < 2) return null;
  if (window.usedPercent > elapsed + 5) return "over";
  if (window.usedPercent < elapsed - 5) return "under";
  return "on";
}

function resetsIn(window, now) {
  if (!window.resetsAt) return null;
  const ms = Date.parse(window.resetsAt) - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const minutes = Math.round(ms / 60000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

function ago(iso, now) {
  const minutes = Math.round((now - Date.parse(iso)) / 60000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m ago`;
  return dateTime.format(new Date(iso));
}

function safeLink(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

const CADENCE_LABELS = { monthly: "Monthly", quarterly: "Quarterly", annual: "Annual", none: "Ends" };
const dateMedium = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

function renewalDetails(renewal, now) {
  if (!renewal) return null;
  const nowDate = new Date(now);
  const todayMid = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  let sortMs = Infinity;
  let dateLabel = "";
  let fullDate = "";
  let daysLeft = null;
  let countdown = "";
  let inputDate = "";

  if (renewal.date) {
    const [y, m, d] = renewal.date.split("-").map(Number);
    const localMid = new Date(y, m - 1, d).getTime();
    sortMs = localMid;
    const noon = new Date(`${renewal.date}T12:00:00`);
    dateLabel = dayShort.format(noon);
    fullDate = dateMedium.format(noon);
    daysLeft = Math.round((localMid - todayMid) / 86400000);
    inputDate = renewal.date;
    countdown = daysLeft < 0 ? `${Math.abs(daysLeft)}d ago` : daysLeft === 0 ? "today" : daysLeft === 1 ? "tomorrow" : `in ${daysLeft}d`;
  } else if (renewal.nextAt) {
    const ms = Date.parse(renewal.nextAt);
    if (!Number.isFinite(ms)) return null;
    sortMs = ms;
    const target = new Date(ms);
    dateLabel = dayShort.format(target);
    fullDate = dateTime.format(target);
    inputDate = dayKey.format(target);
    const diffMs = ms - now;
    if (diffMs <= 0) {
      daysLeft = 0;
      countdown = "now";
    } else if (diffMs < 86400000) {
      daysLeft = 0;
      const hours = Math.max(1, Math.round(diffMs / 3600000));
      countdown = `in ${hours}h`;
    } else {
      const targetMid = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
      daysLeft = Math.max(1, Math.round((targetMid - todayMid) / 86400000));
      countdown = daysLeft === 1 ? "tomorrow" : `in ${daysLeft}d`;
    }
  } else {
    return null;
  }

  const prefix = renewal.estimated ? "~" : "";
  const ended = renewal.cadence === "none" && daysLeft !== null && daysLeft < 0;
  const verb = renewal.verb ?? (ended ? "Ended" : renewal.cadence === "none" ? "Ends" : "Renews");
  const soon = !ended && daysLeft !== null && daysLeft >= 0 && daysLeft <= 5;
  const sortGroup = ended ? 1 : 0;
  const tip = [
    `${verb} ${prefix}${fullDate} (${countdown})`,
    renewal.basis ?? null,
    "Click Edit to set an exact date or mark as cancelled.",
  ].filter(Boolean).join("\n");

  return {
    sortGroup,
    sortMs,
    dateLabel: `${prefix}${dateLabel}`,
    fullDate,
    daysLeft,
    countdown: ended ? "Ended" : countdown,
    inputDate,
    cadence: renewal.cadence ?? "monthly",
    cadenceLabel: ended ? "Ended" : renewal.cadence ? (CADENCE_LABELS[renewal.cadence] ?? "—") : "—",
    verb,
    soon,
    ended,
    estimated: Boolean(renewal.estimated),
    hasOverride: Boolean(renewal.hasOverride),
    tip,
  };
}

function renderRenewalEditor(account, info, draft = null) {
  const defaultDate = draft?.date ?? info?.inputDate ?? dayKey.format(new Date(Date.now() + 30 * 86400000));
  const defaultCadence = draft?.cadence ?? info?.cadence ?? "monthly";
  const disabled = state.savingRenewal ? " disabled" : "";
  return `<form class="renewal-form" data-renewal-form="${escapeHtml(account.id)}">
    <label class="renewal-field">
      <span>Next cycle</span>
      <input type="date" name="date" value="${escapeHtml(defaultDate)}" required${disabled}>
    </label>
    <label class="renewal-field">
      <span>Cadence</span>
      <select name="cadence"${disabled}>
        <option value="monthly"${defaultCadence === "monthly" ? " selected" : ""}>Monthly</option>
        <option value="quarterly"${defaultCadence === "quarterly" ? " selected" : ""}>Quarterly</option>
        <option value="annual"${defaultCadence === "annual" ? " selected" : ""}>Annual</option>
        <option value="none"${defaultCadence === "none" ? " selected" : ""}>Ends / cancelled</option>
      </select>
    </label>
    <div class="renewal-form-actions">
      <button type="submit" class="btn-small primary"${disabled}>${state.savingRenewal ? "Saving…" : "Save"}</button>
      ${info?.hasOverride ? `<button type="button" class="btn-small" data-renewal-clear="${escapeHtml(account.id)}"${disabled}>Reset</button>` : ""}
      <button type="button" class="btn-small" data-renewal-cancel${disabled}>Cancel</button>
    </div>
  </form>`;
}

function renderRenewalsSection(accounts, now, draft) {
  const rows = accounts
    .map((account) => ({ account, info: renewalDetails(account.renewal, now) }))
    .sort((a, b) =>
      (a.info?.sortGroup ?? 2) - (b.info?.sortGroup ?? 2) ||
      (a.info?.sortMs ?? Infinity) - (b.info?.sortMs ?? Infinity) ||
      a.account.label.localeCompare(b.account.label),
    );

  const body = rows.map(({ account, info }) => {
    const color = providerColor(account.provider);
    const link = account.externalUsage?.url ? safeLink(account.externalUsage.url) : null;
    const editing = state.editingRenewal === account.id;
    const dateCell = info
      ? `<span class="${info.soon ? "renewal-soon" : info.ended ? "muted" : "fg"}" data-tip="${escapeHtml(info.tip)}">${escapeHtml(info.dateLabel)}</span>`
      : '<span class="muted">Not set</span>';
    const countdownCell = info
      ? `<span class="${info.soon ? "renewal-soon" : info.ended ? "muted" : ""}">${escapeHtml(info.countdown)}</span>`
      : '<span class="muted">—</span>';
    const cadenceCell = info
      ? `<span class="muted">${escapeHtml(info.cadenceLabel)}${info.estimated ? " · est." : ""}</span>`
      : '<span class="muted">—</span>';
    const editorRow = editing
      ? `<tr class="renewal-editor-row"><td colspan="5">${renderRenewalEditor(account, info, draft?.accountId === account.id ? draft : null)}</td></tr>`
      : "";
    return `<tr>
      <td class="left"><div class="model-cell"><span class="dot" style="background:${color}"></span>${escapeHtml(account.label)}</div></td>
      <td class="figure">${dateCell}</td>
      <td class="figure">${countdownCell}</td>
      <td class="hide-sm">${cadenceCell}</td>
      <td class="renewal-actions"><div class="renewal-actions-inner">
        <button type="button" class="link-btn" data-renewal-edit="${escapeHtml(account.id)}">${info ? "Edit" : "Set"}</button>
        ${link ? `<a class="account-link" href="${escapeHtml(link)}" target="_blank" rel="noreferrer">Manage ↗</a>` : ""}
      </div></td>
    </tr>${editorRow}`;
  }).join("");

  return `<section class="section">
    <div class="section-head">
      <h2>Next billing cycles</h2>
      <span class="account-meta">Sorted soonest first · ~ estimated from signup date</span>
    </div>
    <div class="table-wrap">
      <table class="renewals-table">
        <thead><tr><th class="left">Subscription</th><th>Next cycle</th><th>In</th><th class="hide-sm">Cycle</th><th></th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  </section>`;
}

async function saveRenewal(accountId, { date, cadence }) {
  if (state.savingRenewal) return;
  const saveId = ++renewalSaveId;
  state.savingRenewal = true;
  prefetchController?.abort();
  backgroundController?.abort();
  renderLimits();
  try {
    const body = await fetchJsonWithTimeout("/api/renewals", null, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId, date, cadence }),
      timeoutMs: LIMITS_TIMEOUT_MS,
    });
    if (saveId !== renewalSaveId) return;
    limitsVersion += 1;
    state.savingRenewal = false;
    if (state.editingRenewal === accountId) state.editingRenewal = null;
    applyLimits(body.limits, { updateTimestamp: false });
  } catch (error) {
    if (saveId !== renewalSaveId) return;
    state.savingRenewal = false;
    renderLimits();
    recordError(error, { view: "limits", scheduleAutoRetry: false });
  }
}

function captureRenewalDraft() {
  if (!state.editingRenewal) return null;
  const form = $("limitsView").querySelector(`[data-renewal-form="${CSS.escape(state.editingRenewal)}"]`);
  if (!form) return null;
  const dateInput = form.querySelector('input[name="date"]');
  const cadenceSelect = form.querySelector('select[name="cadence"]');
  const focusedName =
    document.activeElement === dateInput ? "date" :
    document.activeElement === cadenceSelect ? "cadence" : null;
  return {
    accountId: state.editingRenewal,
    date: dateInput?.value ?? null,
    cadence: cadenceSelect?.value ?? null,
    focusedName,
  };
}

function renderLimits() {
  const now = Date.now();
  const accounts = state.limits ?? state.data?.limits ?? null;
  if (!accounts) return;
  if (accounts.length === 0) {
    $("limitsView").innerHTML = '<p class="muted">No provider reports limits.</p>';
    return;
  }
  const draft = captureRenewalDraft();
  const renewalsSummary = renderRenewalsSection(accounts, now, draft);
  $("limitsView").innerHTML = `${renewalsSummary}<div class="limits">${accounts.map((account) => {
    const color = providerColor(account.provider);
    const link = account.externalUsage?.url ? safeLink(account.externalUsage.url) : null;
    const checked = account.checkedAt ? ` · checked ${ago(account.checkedAt, now)}` : "";
    const info = renewalDetails(account.renewal, now);
    const renewalTag = info
      ? `<button type="button" class="renewal-pill${info.soon ? " soon" : ""}" data-renewal-edit="${escapeHtml(account.id)}" data-tip="${escapeHtml(info.tip)}">${escapeHtml(`${info.verb} ${info.dateLabel} · ${info.countdown}`)}</button>`
      : `<button type="button" class="renewal-pill unset" data-renewal-edit="${escapeHtml(account.id)}">Set renewal</button>`;
    const staleNote = account.stale
      ? `<p class="account-empty">Showing the last reading. ${escapeHtml(account.stale.reason)}</p>`
      : "";
    const windows = account.windows?.length
      ? `${staleNote}<div class="windows${account.stale ? " stale" : ""}">${account.windows.map((window) => {
          const remaining = Math.max(0, Math.round(100 - window.usedPercent));
          const timeLeft = windowTiming(window, now);
          const pace = paceOf(window, timeLeft);
          const resets = resetsIn(window, now);
          const resetAt = window.resetsAt ? dateTime.format(new Date(window.resetsAt)) : null;
          const tip = [
            timeLeft !== null ? `${remaining}% left · ${timeLeft}% of the window left` : `${remaining}% left`,
            timeLeft !== null ? "The line is where even spending would be." : null,
            resetAt ? `Resets ${resetAt}${resets ? ` · in ${resets}` : ""}` : null,
          ].filter(Boolean).join("\n");
          const tickAt = timeLeft === null ? null : `clamp(3px, ${timeLeft}%, calc(100% - 3px))`;
          return `
            <span class="win-label"><span class="truncate muted">${escapeHtml(window.label)}</span><span class="left">${remaining}% left</span></span>
            <div class="win-bar" role="img" tabindex="0" aria-label="${escapeHtml(`${window.label}: ${tip.replace(/\n/g, ", ")}`)}" data-tip="${escapeHtml(tip)}">
              <div class="track"></div>
              ${remaining > 0 ? `<div class="fill" style="width:${remaining}%;background:${color}"></div>` : ""}
              ${tickAt ? `<span class="tick" style="left:${tickAt}"></span>` : ""}
            </div>
            <span class="win-meta">${pace ? `<span class="pace" data-tip="${escapeHtml(PACE[pace].label)}"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-label="${escapeHtml(PACE[pace].label)}">${PACE[pace].icon}</svg></span>` : ""}<span class="resets">${resets ? `in ${resets}` : ""}</span></span>`;
        }).join("")}</div>`
      : `<p class="account-empty">${escapeHtml(account.unavailable?.message ?? "No limit windows reported.")}</p>`;
    return `<section class="account">
      <div class="account-head">
        <span class="account-name"><span class="dot" style="background:${color}"></span>${escapeHtml(account.label)}</span>
        <span class="account-meta">${escapeHtml(account.source ?? "")}${escapeHtml(checked)}</span>
        ${renewalTag}
        ${link ? `<a class="account-link" href="${escapeHtml(link)}" target="_blank" rel="noreferrer">Manage ↗</a>` : ""}
      </div>
      ${windows}
    </section>`;
  }).join("")}</div>`;
  if (draft?.focusedName && state.editingRenewal === draft.accountId && !state.savingRenewal) {
    $("limitsView").querySelector(`[data-renewal-form="${CSS.escape(draft.accountId)}"] [name="${draft.focusedName}"]`)?.focus();
  }
}

/* ---------- Tooltips ---------- */

const infoIcon = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>';

function showTooltip(html, x, y) {
  const tip = $("tooltip");
  tip.innerHTML = html;
  tip.hidden = false;
  const { width, height } = tip.getBoundingClientRect();
  const left = Math.min(window.innerWidth - width - 8, Math.max(8, x - width / 2));
  const top = y - height - 8 < 8 ? y + 24 : y - height - 8;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}
const hideTooltip = () => { $("tooltip").hidden = true; };

function tipTarget(event) {
  return event.target instanceof Element ? event.target.closest("[data-tip]") : null;
}
document.addEventListener("pointerover", (event) => {
  const target = tipTarget(event);
  if (!target) return;
  const bounds = target.getBoundingClientRect();
  const lines = target.dataset.tip.split("\n").map((line, i) => `<div class="${i === 0 ? "" : "tt-note"}">${escapeHtml(line)}</div>`).join("");
  showTooltip(lines, bounds.left + bounds.width / 2, bounds.top);
});
document.addEventListener("pointerout", (event) => {
  if (tipTarget(event) && !event.relatedTarget?.closest?.("[data-tip]")) hideTooltip();
});
document.addEventListener("focusin", (event) => {
  const target = tipTarget(event);
  if (!target) return;
  const bounds = target.getBoundingClientRect();
  showTooltip(escapeHtml(target.dataset.tip).replace(/\n/g, "<br>"), bounds.left + bounds.width / 2, bounds.top);
});
document.addEventListener("focusout", hideTooltip);

/* ---------- Controls ---------- */

function switchMetric(metric) {
  state.accessOpen = false;
  if (state.skillOpen) openSkillPage(false);
  state.metric = metric;
  writePreference("metric", state.metric);
  syncControls();
  render();
  if (state.mode === "cloudflare" && !state.authenticated) return;
  if (state.metric === "limits") {
    if (state.limits === null) {
      refreshLimits({ force: false, showLoading: true });
    } else if (!state.editingRenewal && Date.now() - lastLimitsAt >= LIMITS_POLL_MS) {
      refreshLimits({ force: true, showLoading: false });
    }
  } else {
    const held = periodCache.get(state.days);
    if (!state.data || !held || Date.now() - held.at >= PERIOD_TTL_MS) load();
    else prefetchOtherPeriods();
  }
}

for (const button of document.querySelectorAll("[data-days]")) {
  button.addEventListener("click", () => {
    state.days = Number(button.dataset.days);
    writePreference("days", String(state.days));
    load();
  });
}
for (const button of document.querySelectorAll("[data-metric]")) {
  button.addEventListener("click", () => switchMetric(button.dataset.metric));
}
$("usageView").addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const restoreFocus = (selector) => {
    if (selector && typeof CSS !== "undefined" && typeof CSS.escape === "function") {
      $("usageView").querySelector(selector)?.focus();
    }
  };
  const groupByBtn = event.target.closest("[data-group-by]");
  if (groupByBtn) {
    const next = groupByBtn.dataset.groupBy === "model" ? "model" : "provider";
    if (next !== state.groupBy) {
      state.groupBy = next;
      writePreference("groupBy", state.groupBy);
      renderUsage();
    }
    restoreFocus(`[data-group-by="${CSS.escape(state.groupBy)}"]`);
    return;
  }
  const breakdown = event.target.closest("[data-breakdown]");
  if (breakdown) {
    state.breakdown = breakdown.dataset.breakdown;
    renderUsage();
    restoreFocus(`[data-breakdown="${CSS.escape(state.breakdown)}"]`);
    return;
  }
  if (!state.data) return;
  const metric = state.metric === "tokens" ? "tokens" : "cost";
  if (state.groupBy === "model") {
    const { series: allModelSeries } = buildModelSeries(mergeModelsByName(state.data.models, metric));
    if (event.target.closest("[data-show-all-series]")) {
      state.hiddenModels.clear();
      writeHiddenModels(allModelSeries);
      renderUsage();
      $("usageView").querySelector(".provider-toggle")?.focus();
      return;
    }
    const soloSeries = event.target.closest("[data-solo-series]");
    if (soloSeries) {
      const target = soloSeries.dataset.soloSeries;
      const visible = allModelSeries.filter((item) => !isModelSeriesHidden(item.key));
      if (visible.length === 1 && visible[0].key === target) {
        state.hiddenModels.clear();
      } else {
        state.hiddenModels = new Set(allModelSeries.filter((item) => item.key !== target).map((item) => item.key));
      }
      writeHiddenModels(allModelSeries);
      renderUsage();
      restoreFocus(`[data-solo-series="${CSS.escape(target)}"]`);
      return;
    }
    const toggleSeries = event.target.closest("[data-toggle-series]");
    if (toggleSeries) {
      const key = toggleSeries.dataset.toggleSeries;
      if (state.hiddenModels.has(key)) state.hiddenModels.delete(key);
      else state.hiddenModels.add(key);
      writeHiddenModels(allModelSeries);
      renderUsage();
      restoreFocus(`[data-toggle-series="${CSS.escape(key)}"]`);
    }
    return;
  }
  const activeProviders = state.data.providers.filter((row) => row.totalTokens > 0 || row.costUsd > 0);
  const allSeries = buildChartSeries(activeProviders, metric);

  if (event.target.closest("[data-show-all-series]")) {
    state.hiddenSeries.clear();
    writeHiddenSeries(allSeries);
    renderUsage();
    $("usageView").querySelector(".provider-toggle")?.focus();
    return;
  }
  const soloSeries = event.target.closest("[data-solo-series]");
  if (soloSeries) {
    const target = soloSeries.dataset.soloSeries;
    const visible = allSeries.filter((item) => !isSeriesHidden(item.provider, item.accountId));
    if (visible.length === 1 && visible[0].key === target) {
      state.hiddenSeries.clear();
    } else {
      state.hiddenSeries = new Set(allSeries.filter((item) => item.key !== target).map((item) => item.key));
    }
    writeHiddenSeries(allSeries);
    renderUsage();
    restoreFocus(`[data-solo-series="${CSS.escape(target)}"]`);
    return;
  }
  const soloProvider = event.target.closest("[data-solo-provider]");
  if (soloProvider) {
    const provider = soloProvider.dataset.soloProvider;
    const targetKeys = new Set(allSeries.filter((item) => item.provider === provider).map((item) => item.key));
    const visible = allSeries.filter((item) => !isSeriesHidden(item.provider, item.accountId));
    const alreadySolo = visible.length === targetKeys.size && visible.every((item) => targetKeys.has(item.key));
    if (alreadySolo) {
      state.hiddenSeries.clear();
    } else {
      const others = new Set(activeProviders.filter((p) => p.provider !== provider).map((p) => seriesKey(p.provider, null)));
      for (const item of allSeries) if (item.provider !== provider) others.add(item.key);
      state.hiddenSeries = others;
    }
    writeHiddenSeries(allSeries);
    renderUsage();
    restoreFocus(`[data-solo-provider="${CSS.escape(provider)}"]`);
    return;
  }
  const toggleSeries = event.target.closest("[data-toggle-series]");
  if (toggleSeries) {
    const key = toggleSeries.dataset.toggleSeries;
    const target = allSeries.find((item) => item.key === key);
    if (target) {
      const providerKey = seriesKey(target.provider, null);
      if (target.accountId && state.hiddenSeries.has(providerKey)) {
        // Expanding a provider-level hide into explicit sibling hides when unhiding one account.
        state.hiddenSeries.delete(providerKey);
        for (const sibling of allSeries) {
          if (sibling.provider === target.provider && sibling.key !== key) state.hiddenSeries.add(sibling.key);
        }
      } else if (state.hiddenSeries.has(key)) {
        state.hiddenSeries.delete(key);
      } else {
        state.hiddenSeries.add(key);
      }
      writeHiddenSeries(allSeries);
      renderUsage();
      restoreFocus(`[data-toggle-series="${CSS.escape(key)}"]`);
    }
    return;
  }
  const toggleProvider = event.target.closest("[data-toggle-provider]");
  if (toggleProvider) {
    const provider = toggleProvider.dataset.toggleProvider;
    const providerKey = seriesKey(provider, null);
    const items = allSeries.filter((item) => item.provider === provider);
    // Tri-state toggle: partial or off -> show all; all on -> hide all.
    const anyHidden = items.some((item) => isSeriesHidden(item.provider, item.accountId));
    if (anyHidden) {
      state.hiddenSeries.delete(providerKey);
      for (const item of items) state.hiddenSeries.delete(item.key);
    } else {
      state.hiddenSeries.add(providerKey);
      for (const item of items) state.hiddenSeries.add(item.key);
    }
    writeHiddenSeries(allSeries);
    renderUsage();
    restoreFocus(`[data-toggle-provider="${CSS.escape(provider)}"]`);
  }
});
$("limitsView").addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const edit = event.target.closest("[data-renewal-edit]");
  if (edit) {
    const id = edit.dataset.renewalEdit;
    state.editingRenewal = state.editingRenewal === id ? null : id;
    hideTooltip();
    renderLimits();
    if (state.editingRenewal) {
      const input = $("limitsView").querySelector(`[data-renewal-form="${CSS.escape(id)}"] input[name="date"]`);
      input?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      input?.focus();
    }
    return;
  }
  const clear = event.target.closest("[data-renewal-clear]");
  if (clear) {
    saveRenewal(clear.dataset.renewalClear, { date: null });
    return;
  }
  if (event.target.closest("[data-renewal-cancel]")) {
    state.editingRenewal = null;
    renderLimits();
  }
});
$("limitsView").addEventListener("submit", (event) => {
  const form = event.target instanceof HTMLFormElement ? event.target.closest("[data-renewal-form]") : null;
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  saveRenewal(form.dataset.renewalForm, {
    date: String(data.get("date") ?? ""),
    cadence: String(data.get("cadence") ?? "monthly"),
  });
});
function handleErrorAction(event) {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest("[data-retry]")) {
    retryActiveView({ resetBackoff: true });
    return;
  }
  if (event.target.closest("[data-dismiss-error]")) {
    if (state.error) {
      state.error = { ...state.error, dismissed: true };
      renderNotices();
    }
    return;
  }
  if (event.target.closest("[data-dismiss-connected]")) {
    state.connectedNotice = false;
    renderNotices();
    return;
  }
  if (event.target.closest("[data-enable-auto-refresh]")) {
    setAutoRefresh(true);
    return;
  }
  const switchBtn = event.target.closest("[data-switch-metric]");
  if (switchBtn) {
    switchMetric(switchBtn.dataset.switchMetric);
  }
}

function setAutoRefresh(enabled) {
  state.autoRefresh = Boolean(enabled);
  writePreference("autoRefresh", state.autoRefresh ? "1" : "0");
  if (state.autoRefresh) {
    const view = activeView();
    const hasViewError = state.error && (state.error.view === view || state.error.view === "global");
    if (hasViewError) {
      retryActiveView({ resetBackoff: true });
      return;
    }
  } else {
    state.nextRetryAt = null;
  }
  syncAutoRefreshStatus();
  renderNotices();
  renderErrorView();
}

$("notices").addEventListener("click", handleErrorAction);
$("errorView").addEventListener("click", handleErrorAction);
$("autoRefresh").addEventListener("click", () => setAutoRefresh(!state.autoRefresh));
$("accessBtn").addEventListener("click", () => {
  state.accessOpen = !state.accessOpen;
  if (state.skillOpen) openSkillPage(false);
  if (!state.accessOpen) state.newToken = null;
  syncControls();
  if (state.accessOpen) loadAccessPanel();
  else render();
});
$("skillBtn").addEventListener("click", () => openSkillPage(!state.skillOpen));
function handleHashChange() {
  state.connectReq = parseConnectHash();
  if (location.hash === "#connected") {
    state.connectedNotice = true;
    history.replaceState(null, "", `${location.pathname}${location.search}`);
  }
  renderAuthView();
  renderConnectView();
  renderNotices();
  const open = location.hash === "#skill";
  if (open !== state.skillOpen) openSkillPage(open);
  else syncControls();
}
window.addEventListener("popstate", handleHashChange);
window.addEventListener("hashchange", handleHashChange);
$("connectView").addEventListener("click", async (event) => {
  if (!(event.target instanceof Element) || !state.connectReq || state.connectBusy) return;
  if (event.target.closest("[data-connect-cancel]")) {
    const req = state.connectReq;
    const params = new URLSearchParams({ state: req.state, cancelled: "1" });
    state.connectReq = null;
    history.replaceState(null, "", `${location.pathname}${location.search}`);
    syncControls();
    renderConnectView();
    window.location.assign(`http://127.0.0.1:${req.port}/callback?${params.toString()}`);
    return;
  }
  if (!event.target.closest("[data-connect-approve]")) return;
  const req = state.connectReq;
  state.connectBusy = true;
  state.connectError = null;
  renderConnectView();
  try {
    const [syncRes, agentRes] = await Promise.all([
      fetchJsonWithTimeout("/api/tokens", null, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: `${req.machine} sync`.slice(0, 64), scope: "sync" }),
        timeoutMs: LIMITS_TIMEOUT_MS,
      }),
      fetchJsonWithTimeout("/api/tokens", null, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: `${req.machine} agent`.slice(0, 64), scope: "limits:read" }),
        timeoutMs: LIMITS_TIMEOUT_MS,
      }),
    ]);
    const params = new URLSearchParams({
      state: req.state,
      sync: syncRes.token,
      agent: agentRes.token,
    });
    window.location.assign(`http://127.0.0.1:${req.port}/callback?${params.toString()}`);
  } catch (error) {
    state.connectBusy = false;
    state.connectError = error?.message || "Could not create device tokens.";
    renderConnectView();
  }
});
$("skillView").addEventListener("click", async (event) => {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest("[data-skill-install]")) {
    loadSkillPage({ install: true });
    return;
  }
  const copy = event.target.closest("[data-copy]");
  if (!copy) return;
  try {
    await navigator.clipboard.writeText(copy.dataset.copy);
    copy.textContent = "Copied";
    setTimeout(() => { copy.textContent = "Copy"; }, 1500);
  } catch { /* clipboard unavailable */ }
});
$("refresh").addEventListener("click", () => {
  if (state.skillOpen) loadSkillPage();
  else if (state.accessOpen) loadAccessPanel();
  else retryActiveView({ resetBackoff: true });
});

$("authView").addEventListener("submit", async (event) => {
  if (!(event.target instanceof HTMLFormElement)) return;
  const loginForm = event.target.closest("[data-auth-login-form]");
  const setupForm = event.target.closest("[data-auth-setup-form]");
  if (!loginForm && !setupForm) return;
  event.preventDefault();
  if (state.authBusy) return;
  // Read form values before changing form state so inputs remain intact during submission.
  const data = new FormData(event.target);
  state.authBusy = true;
  state.authError = null;
  renderAuthView();
  try {
    if (setupForm) {
      await fetchJsonWithTimeout("/api/auth/setup", null, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          setupToken: String(data.get("setupToken") ?? ""),
          passphrase: String(data.get("passphrase") ?? ""),
        }),
        timeoutMs: LIMITS_TIMEOUT_MS,
      });
      state.configured = true;
      state.authError = null;
    } else {
      await fetchJsonWithTimeout("/api/auth/login", null, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase: String(data.get("passphrase") ?? "") }),
        timeoutMs: LIMITS_TIMEOUT_MS,
      });
      state.authenticated = true;
      state.authError = null;
      syncControls();
      renderAuthView();
      renderConnectView();
      if (state.connectReq) return;
      if (state.skillOpen) loadSkillPage();
      if (state.metric === "limits") refreshLimits({ force: false, showLoading: true });
      else load();
    }
  } catch (error) {
    state.authError = error?.message || "Authentication failed.";
  } finally {
    state.authBusy = false;
    syncControls();
    renderAuthView();
  }
});

$("accessView").addEventListener("click", async (event) => {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest("[data-close-access]")) {
    state.accessOpen = false;
    state.newToken = null;
    syncControls();
    render();
    return;
  }
  if (event.target.closest("[data-dismiss-new-token]")) {
    state.newToken = null;
    renderAccessView();
    return;
  }
  if (event.target.closest("[data-copy-token]") && state.newToken?.token) {
    try {
      await navigator.clipboard.writeText(state.newToken.token);
      const btn = event.target.closest("[data-copy-token]");
      btn.textContent = "Copied";
    } catch { /* clipboard unavailable */ }
    return;
  }
  const copyBtn = event.target.closest("[data-copy]");
  if (copyBtn) {
    try {
      await navigator.clipboard.writeText(copyBtn.dataset.copy);
      copyBtn.textContent = "Copied";
      setTimeout(() => { copyBtn.textContent = "Copy"; }, 1500);
    } catch { /* clipboard unavailable */ }
    return;
  }
  if (event.target.closest("[data-logout]")) {
    try {
      await fetchJsonWithTimeout("/api/auth/logout", null, { method: "POST", timeoutMs: LIMITS_TIMEOUT_MS });
    } catch { /* ignore */ }
    handleUnauthorized();
    return;
  }
  const revokeBtn = event.target.closest("[data-revoke-token]");
  if (revokeBtn) {
    try {
      await fetchJsonWithTimeout(`/api/tokens/${encodeURIComponent(revokeBtn.dataset.revokeToken)}`, null, {
        method: "DELETE",
        timeoutMs: LIMITS_TIMEOUT_MS,
      });
      loadAccessPanel();
    } catch (error) {
      recordError(error, { view: "global", scheduleAutoRetry: false });
    }
    return;
  }
  const delMachine = event.target.closest("[data-delete-machine]");
  if (delMachine) {
    try {
      await fetchJsonWithTimeout(`/api/machines/${encodeURIComponent(delMachine.dataset.deleteMachine)}`, null, {
        method: "DELETE",
        timeoutMs: LIMITS_TIMEOUT_MS,
      });
      loadAccessPanel();
    } catch (error) {
      recordError(error, { view: "global", scheduleAutoRetry: false });
    }
  }
});

$("accessView").addEventListener("submit", async (event) => {
  const form = event.target instanceof HTMLFormElement ? event.target.closest("[data-create-token-form]") : null;
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  try {
    const res = await fetchJsonWithTimeout("/api/tokens", null, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: String(data.get("name") ?? "").trim(),
        scope: String(data.get("scope") ?? "limits:read"),
      }),
      timeoutMs: LIMITS_TIMEOUT_MS,
    });
    state.newToken = { token: res.token, scope: res.meta?.scope ?? "limits:read" };
    await loadAccessPanel();
  } catch (error) {
    recordError(error, { view: "global", scheduleAutoRetry: false });
  }
});

// 1-second tick updates countdowns and triggers auto-refresh or error retries when visible.
setInterval(() => {
  if (state.mode === "cloudflare" && !state.authenticated) return;
  syncAutoRefreshStatus();
  if (document.hidden || !state.autoRefresh || state.loading || state.bgRefreshing || state.editingRenewal || state.accessOpen || state.skillOpen) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const now = Date.now();
  const view = activeView();
  const hasViewError = state.error && (state.error.view === view || state.error.view === "global");
  if (hasViewError && state.nextRetryAt && now >= state.nextRetryAt) {
    state.nextRetryAt = null;
    if (view === "limits") {
      refreshLimits({ force: true, showLoading: !hasActiveViewData() });
    } else if (hasActiveViewData()) {
      refreshUsageInBackground({ force: true });
    } else {
      load(true);
    }
    return;
  }
  if (view === "limits") {
    if (state.limits !== null && now - lastLimitsAt >= LIMITS_POLL_MS) {
      refreshLimits({ force: true, showLoading: false });
    }
  } else if (state.data !== null && now - lastUsageAt >= USAGE_POLL_MS) {
    refreshUsageInBackground({ force: false });
  }
}, 1000);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.editingRenewal && !state.savingRenewal) {
    state.editingRenewal = null;
    renderLimits();
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden || state.loading || state.bgRefreshing) return;
  if (state.mode === "cloudflare" && !state.authenticated) return;
  syncAutoRefreshStatus();
  if (!state.autoRefresh || state.accessOpen || state.skillOpen) return;
  const view = activeView();
  const hasViewError = state.error && (state.error.view === view || state.error.view === "global");
  if (hasViewError) {
    retryActiveView({ resetBackoff: true });
    return;
  }
  if (view === "limits") {
    if (!state.editingRenewal && (state.limits === null || Date.now() - lastLimitsAt >= LIMITS_POLL_MS)) {
      refreshLimits({ force: true, showLoading: state.limits === null });
    }
  } else {
    const held = periodCache.get(state.days);
    if (!state.data) load();
    else if (!held || Date.now() - held.at >= USAGE_POLL_MS) refreshUsageInBackground({ force: false });
  }
});
window.addEventListener("online", () => {
  if (state.mode === "cloudflare" && !state.authenticated) return;
  if (state.autoRefresh && !state.loading) retryActiveView({ resetBackoff: true });
  else syncAutoRefreshStatus();
});
window.addEventListener("offline", () => {
  if (state.mode === "cloudflare" && !state.authenticated) return;
  recordError(new TypeError("Network offline"), { view: activeView(), scheduleAutoRetry: false });
});
window.addEventListener("error", (event) => {
  if (event.error) recordError(event.error, { view: "global", scheduleAutoRetry: false });
});
window.addEventListener("unhandledrejection", (event) => {
  if (event.reason && event.reason?.name !== "AbortError") {
    recordError(event.reason instanceof Error ? event.reason : new Error(String(event.reason)), {
      view: "global",
      scheduleAutoRetry: false,
    });
  }
});

async function boot() {
  syncControls();
  try {
    const status = await fetchJsonWithTimeout("/api/auth/status", null, { timeoutMs: 10000 });
    state.mode = status.mode === "cloudflare" ? "cloudflare" : "local";
    state.configured = status.configured !== false;
    state.authenticated = status.authenticated !== false;
  } catch {
    // Fall back to direct load so normal error page & auto-retry handle unreachable server.
    state.mode = "local";
    state.authenticated = true;
  }
  syncControls();
  renderAuthView();
  renderConnectView();
  renderNotices();
  if (state.mode === "cloudflare" && !state.authenticated) return;
  if (state.connectReq) return;
  if (state.skillOpen) loadSkillPage();
  if (state.metric === "limits") {
    refreshLimits({ force: false, showLoading: true });
  } else {
    load();
  }
}

boot();
