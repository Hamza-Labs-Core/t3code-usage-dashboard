import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { collectAllUsage, readPricing, readT3Settings } from "./collectors.js";
import { knownLimitAccountIds, readLimits } from "./limits.js";
import { saveRenewalOverride } from "./renewals.js";
import { installSkillEverywhere, skillCoverage, syncSkillTargets } from "./skill.js";
import { aggregateRecords } from "./usage.js";
import { safeError } from "./util.js";

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

function windowFrom(url) {
  const untilMs = Math.min(Number(url.searchParams.get("until")) || Date.now(), Date.now() + 300000);
  const sinceMs = Number(url.searchParams.get("since")) || untilMs - 7 * 86400000;
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || sinceMs >= untilMs || untilMs - sinceMs > 92 * 86400000) {
    throw new Error("Invalid usage window. Choose a range of 92 days or less.");
  }
  return { sinceMs, untilMs };
}

async function dashboard(url) {
  const { sinceMs, untilMs } = windowFrom(url);
  const timeZone = url.searchParams.get("timeZone") || "UTC";
  const force = url.searchParams.get("refresh") === "1";
  const settings = readT3Settings();
  const pricing = readPricing(settings);
  const [collected, limits] = await Promise.all([collectAllUsage(settings, sinceMs, force), readLimits(settings, force)]);
  const { sources, records, multiAccountProviders } = collected;
  const usage = aggregateRecords(records, {
    sinceMs,
    untilMs,
    timeZone,
    rates: pricing.rates,
    overrides: pricing.overrides,
    aliases: pricing.aliases,
    modelFilter: pricing.modelFilter,
    multiAccountProviders,
  });
  return {
    ...usage,
    limits,
    sources,
    meta: {
      readAt: new Date().toISOString(),
      sinceMs,
      untilMs,
      timeZone,
      pricingFetchedAt: pricing.fetchedAt,
      liveLimits: process.env.DASHBOARD_LIVE_LIMITS !== "0",
      recordsScanned: records.length,
    },
  };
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

async function widgetSummary(url) {
  const force = url.searchParams.get("refresh") === "1";
  const includeSpend = url.searchParams.get("spend") !== "0";
  const timeZone = url.searchParams.get("timeZone") || "UTC";
  const settings = readT3Settings();
  const untilMs = Date.now();
  const weekSinceMs = untilMs - 7 * 86400000;
  const todaySinceMs = untilMs - 86400000;

  const [limits, collected] = await Promise.all([
    readLimits(settings, force),
    includeSpend ? collectAllUsage(settings, weekSinceMs, force) : Promise.resolve(null),
  ]);

  let spend = null;
  if (collected) {
    const pricing = readPricing(settings);
    const common = {
      untilMs,
      timeZone,
      rates: pricing.rates,
      overrides: pricing.overrides,
      aliases: pricing.aliases,
      modelFilter: pricing.modelFilter,
      multiAccountProviders: collected.multiAccountProviders,
    };
    const todayAgg = aggregateRecords(collected.records, { ...common, sinceMs: todaySinceMs });
    const weekAgg = aggregateRecords(collected.records, { ...common, sinceMs: weekSinceMs });
    spend = {
      todayUsd: Number((todayAgg.summary?.costUsd ?? 0).toFixed(2)),
      weekUsd: Number((weekAgg.summary?.costUsd ?? 0).toFixed(2)),
      todayTokens: todayAgg.summary?.totalTokens ?? 0,
      weekTokens: weekAgg.summary?.totalTokens ?? 0,
    };
  }

  return {
    mode: "local",
    readAt: new Date(untilMs).toISOString(),
    syncedAt: null,
    limits: limits.map(summarizeWidgetAccount),
    spend,
  };
}

function skillPage() {
  try {
    syncSkillTargets();
  } catch {
    // Best-effort auto-install for newly added accounts.
  }
  return {
    canInstall: true,
    machines: [{
      id: "local",
      label: os.hostname().replace(/\.local$/i, "") || "This computer",
      updatedAt: new Date().toISOString(),
      accounts: skillCoverage({ includePaths: true }),
    }],
  };
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readJsonBody(request, maxBytes = 16384) {
  const contentType = String(request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (contentType && contentType !== "application/json") {
    return Promise.reject(new HttpError(415, "Content-Type must be application/json."));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    request.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        request.pause();
        reject(new HttpError(413, "Request body too large."));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new HttpError(400, "Invalid JSON body."));
      }
    });
    request.on("error", (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}

function json(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

// Binding to 127.0.0.1 is not enough: a rebound DNS name can point a hostile page at this port.
// Only answer requests addressed to the loopback names, and refuse cross-site API calls.
function isLocalRequest(request) {
  const port = server.address()?.port;
  const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  if (!allowed.has(request.headers.host ?? "")) return false;
  const site = request.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.origin;
  return !origin || allowed.has(origin.replace(/^https?:\/\//, ""));
}

const server = http.createServer(async (request, response) => {
  try {
    if (!isLocalRequest(request)) return json(response, 403, { error: "Forbidden." });
    let url;
    try {
      url = new URL(request.url ?? "/", "http://localhost");
    } catch {
      return json(response, 400, { error: "Malformed request." });
    }
    if (url.pathname === "/api/health") return json(response, 200, { ok: true, mode: "local" });
    if (url.pathname === "/api/auth/status") return json(response, 200, { mode: "local", configured: true, authenticated: true });
    if (url.pathname === "/api/dashboard") return json(response, 200, await dashboard(url));
    if (url.pathname === "/api/widget") return json(response, 200, await widgetSummary(url));
    if (url.pathname === "/api/limits") {
      const force = url.searchParams.get("refresh") === "1";
      return json(response, 200, { limits: await readLimits(readT3Settings(), force), readAt: new Date().toISOString() });
    }
    if (url.pathname === "/api/skill" && request.method === "GET") return json(response, 200, skillPage());
    if (url.pathname === "/api/skill/install" && request.method === "POST") {
      await readJsonBody(request);
      const failed = installSkillEverywhere().filter((r) => r.status === "failed");
      return json(response, 200, { ...skillPage(), failed: failed.map((r) => `${r.labels.join(", ")}: ${r.error}`) });
    }
    if (url.pathname === "/api/renewals" && request.method === "PUT") {
      const body = await readJsonBody(request);
      saveRenewalOverride(body?.accountId, { date: body?.date, cadence: body?.cadence }, knownLimitAccountIds());
      return json(response, 200, { limits: await readLimits(readT3Settings(), false), readAt: new Date().toISOString() });
    }
    if (url.pathname.startsWith("/api/")) return json(response, 404, { error: "Not found." });
    let relative;
    try {
      relative = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    } catch {
      return json(response, 400, { error: "Malformed path." });
    }
    const file = path.resolve(publicDir, `.${relative}`);
    if (!file.startsWith(publicDir + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return json(response, 404, { error: "Not found." });
    }
    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-cache",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
    });
    // pipe() does not forward read errors; a file swapped out mid-request would otherwise crash the server.
    fs.createReadStream(file)
      .on("error", () => response.destroy())
      .pipe(response);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (!response.headersSent) json(response, status, { error: safeError(error) });
    if (status === 413) request.destroy();
  }
});

const portArgument = process.argv.indexOf("--port");
const port = Number(portArgument >= 0 ? process.argv[portArgument + 1] : process.env.PORT ?? 4789);
const host = "127.0.0.1";
const skillSyncInterval = setInterval(() => {
  try {
    syncSkillTargets();
  } catch {
    // Best-effort periodic check for new agent accounts.
  }
}, 60_000);
skillSyncInterval.unref();

server.listen(Number.isInteger(port) ? port : 4789, host, () => {
  const address = server.address();
  console.log(`Usage dashboard: http://${host}:${typeof address === "object" && address ? address.port : port}`);
  // Warm limits asynchronously after listen; avoid synchronous disk scans at boot so /api/health
  // and /api/limits always respond immediately.
  setTimeout(async () => {
    try {
      syncSkillTargets();
    } catch {
      // Best-effort skill sync for new accounts.
    }
    try {
      await readLimits(readT3Settings(), false);
    } catch {
      // Best-effort warm-up.
    }
  }, 50).unref();
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    clearInterval(skillSyncInterval);
    server.close(() => process.exit(0));
  });
}
