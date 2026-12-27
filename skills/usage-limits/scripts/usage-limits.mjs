#!/usr/bin/env node
// Zero-dependency agent CLI for checking AI provider limits & usage from a self-hosted
// Cloudflare Usage Dashboard Worker (or local http://127.0.0.1:4789).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { Writable } from "node:stream";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const KEYCHAIN_SERVICE = "t3code-usage-dashboard-agent";
const DEFAULT_LOCAL_URL = "http://127.0.0.1:4789";

function configDir() {
  return path.resolve(
    process.env.USAGE_DASHBOARD_CONFIG_DIR ??
      path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "usage-dashboard"),
  );
}
const configFile = () => path.join(configDir(), "agent.json");

function isLoopbackHost(hostname) {
  return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname);
}

function validateUrl(raw) {
  const url = new URL(raw);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
    throw new Error("Remote dashboard URL must use https:// (http:// is allowed only for loopback).");
  }
  if (url.username || url.password) throw new Error("Dashboard URL must not embed credentials.");
  return url.origin + url.pathname.replace(/\/+$/, "");
}

async function saveKeychainToken(account, token) {
  if (process.platform !== "darwin") return false;
  try {
    await execFileAsync(
      "/usr/bin/security",
      ["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", account, "-w", token],
      { timeout: 5000 },
    );
    return true;
  } catch {
    return false;
  }
}

async function readKeychainToken(account) {
  if (process.platform !== "darwin") return null;
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"],
      { timeout: 5000, maxBuffer: 64 * 1024 },
    );
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

function readAgentConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), "utf8"));
  } catch {
    return null;
  }
}

function writeAgentConfig(data) {
  fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const tmp = `${configFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, configFile());
}

async function loadTarget(args) {
  const saved = readAgentConfig();
  const rawUrl = args.url || process.env.USAGE_DASHBOARD_URL || saved?.url || DEFAULT_LOCAL_URL;
  const url = validateUrl(rawUrl);
  const parsed = new URL(url);
  const envToken = process.env.USAGE_DASHBOARD_TOKEN?.trim() || null;
  const savedMatchesHost = saved?.url && new URL(saved.url).host === parsed.host;
  const token =
    envToken ||
    (savedMatchesHost && saved.tokenStorage === "keychain" ? await readKeychainToken(parsed.host) : null) ||
    (savedMatchesHost ? saved.token : null) ||
    null;
  if (!isLoopbackHost(parsed.hostname) && !token) {
    throw new Error(
      `No read token found for ${url}. Run \`node usage-limits.mjs configure --url "${url}"\` or set USAGE_DASHBOARD_TOKEN.`,
    );
  }
  return { url, token, isLocal: isLoopbackHost(parsed.hostname) && !token };
}

async function readTokenFromPrompt() {
  if (process.env.USAGE_DASHBOARD_TOKEN) return process.env.USAGE_DASHBOARD_TOKEN.trim();
  if (!process.stdin.isTTY) {
    const text = fs.readFileSync(0, "utf8").trim();
    if (!text) throw new Error("Provide token via stdin, USAGE_DASHBOARD_TOKEN, or interactive prompt.");
    return text;
  }
  return new Promise((resolve, reject) => {
    // readline clears the line when it starts, so mute its output and print the label ourselves.
    const muted = new Writable({ write: (_chunk, _enc, done) => done() });
    const rl = readline.createInterface({ input: process.stdin, output: muted, terminal: true });
    rl.on("SIGINT", () => {
      rl.close();
      process.stdout.write("\n");
      process.exit(130);
    });
    process.stdout.write("Read-only token (ud_lim_... or ud_use_...): ");
    rl.question("", (answer) => {
      rl.close();
      process.stdout.write("\n");
      const trimmed = answer.trim();
      if (!trimmed) reject(new Error("Token cannot be empty."));
      else resolve(trimmed);
    });
  });
}

async function fetchApi(target, endpoint, timeoutMs = 15000) {
  const headers = { Accept: "application/json" };
  if (target.token) headers.Authorization = `Bearer ${target.token}`;
  const response = await fetch(`${target.url}${endpoint}`, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON response.
  }
  if (!response.ok) {
    throw new Error(body?.error ?? `HTTP ${response.status} from ${endpoint}`);
  }
  return body;
}

function remainingPercent(window) {
  return Math.max(0, Math.round(100 - (Number(window?.usedPercent) || 0)));
}

function isWindowExhausted(window) {
  return Number.isFinite(window?.usedPercent) && remainingPercent(window) === 0;
}

function isWeeklyExhausted(account) {
  const weekly = (account.windows ?? []).filter((w) => w.kind === "weekly");
  if (weekly.length === 0) return false;
  const overall = weekly.filter((w) => w.id === "seven_day" || /^weekly$/i.test(String(w.label ?? "").trim()));
  if (overall.length > 0) return overall.some(isWindowExhausted);
  return weekly.every(isWindowExhausted);
}

function isMonthlyExhausted(account) {
  const monthly = (account.windows ?? []).filter(
    (w) => w.kind === "monthly" && !/\bmcp\b/i.test(String(w.label ?? "")),
  );
  return monthly.length > 0 && monthly.every(isWindowExhausted);
}

function isAvailable(account) {
  const windows = account.windows ?? [];
  if (windows.length === 0) return false;
  if (isWeeklyExhausted(account)) return false;
  if (isMonthlyExhausted(account)) return false;
  const session = windows.filter((w) => w.kind === "session");
  if (session.length > 0 && session.every(isWindowExhausted)) return false;
  return true;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "now";
  const mins = Math.round(ms / 60000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const remMins = mins % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${remMins}m`;
  return `${Math.max(1, remMins)}m`;
}

function summarizeAccount(account, now) {
  const windows = (account.windows ?? []).map((w) => {
    const left = remainingPercent(w);
    const resetsInMs = w.resetsAt ? Date.parse(w.resetsAt) - now : null;
    return {
      id: w.id,
      label: w.label,
      kind: w.kind,
      remainingPercent: left,
      usedPercent: Math.round((Number(w.usedPercent) || 0) * 10) / 10,
      resetsAt: w.resetsAt ?? null,
      resetsIn: resetsInMs !== null && resetsInMs > 0 ? formatDuration(resetsInMs) : null,
    };
  });
  return {
    id: account.id,
    provider: account.provider,
    label: account.label,
    available: isAvailable(account),
    weeklyExhausted: isWeeklyExhausted(account),
    monthlyExhausted: isMonthlyExhausted(account),
    stale: Boolean(account.stale),
    checkedAt: account.checkedAt ?? null,
    windows,
    unavailable: account.unavailable?.message ?? null,
  };
}

function parseArgs(argv) {
  const command = argv[0] && !argv[0].startsWith("-") ? argv[0] : "limits";
  const args = { command };
  for (let i = argv[0] && !argv[0].startsWith("-") ? 1 : 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "--url") args.url = argv[++i];
    else if (tok === "--provider") args.provider = argv[++i];
    else if (tok === "--machine") args.machine = argv[++i];
    else if (tok === "--days") args.days = Number(argv[++i]);
    else if (tok === "--available") args.available = true;
    else if (tok === "--refresh") args.refresh = true;
    else if (tok === "--json") args.json = true;
    else if (tok === "-h" || tok === "--help") args.command = "help";
  }
  return args;
}

async function cmdConfigure(args) {
  if (!args.url) throw new Error("--url is required, e.g. `node usage-limits.mjs configure --url https://usage.example.com`");
  const url = validateUrl(args.url);
  const parsed = new URL(url);
  if (isLoopbackHost(parsed.hostname) && !process.env.USAGE_DASHBOARD_TOKEN) {
    writeAgentConfig({ url, tokenStorage: "none" });
    console.log(`Configured local usage dashboard at ${url}.`);
    return;
  }
  const token = await readTokenFromPrompt();
  const whoami = await fetchApi({ url, token }, "/api/auth/whoami");
  if (!["limits:read", "usage:read"].includes(whoami?.scope)) {
    throw new Error(`Token has scope "${whoami?.scope ?? "unknown"}". Use a read-only limits:read or usage:read token.`);
  }
  const inKeychain = await saveKeychainToken(parsed.host, token);
  writeAgentConfig({
    url,
    tokenStorage: inKeychain ? "keychain" : "file",
    ...(inKeychain ? {} : { token }),
  });
  console.log(
    `Configured agent client for ${url} (scope: ${whoami.scope}, token stored in ${inKeychain ? "macOS Keychain" : configFile()}).`,
  );
}

async function cmdWhoami(args) {
  const target = await loadTarget(args);
  const endpoint = target.isLocal ? "/api/health" : "/api/auth/whoami";
  const body = await fetchApi(target, endpoint);
  const result = target.isLocal
    ? { url: target.url, mode: body?.mode ?? "local", scope: "local-read", ok: Boolean(body?.ok) }
    : { url: target.url, ...body };
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else console.log(`Connected to ${target.url} (mode: ${result.mode}, scope: ${result.scope}${result.lastSyncAt ? `, last sync: ${result.lastSyncAt}` : ""})`);
}

async function cmdLimits(args, { onlyBest = false } = {}) {
  const target = await loadTarget(args);
  const params = new URLSearchParams();
  if (args.refresh) params.set("refresh", "1");
  if (args.machine) params.set("machine", args.machine);
  const qs = params.toString();
  const body = await fetchApi(target, `/api/limits${qs ? `?${qs}` : ""}`);
  const now = Date.now();
  let accounts = (body?.limits ?? []).map((a) => summarizeAccount(a, now));
  if (args.provider) {
    const q = args.provider.toLowerCase();
    accounts = accounts.filter((a) => a.provider.toLowerCase() === q || a.label.toLowerCase().includes(q));
  }
  if (args.available || onlyBest) {
    accounts = accounts.filter((a) => a.available);
  }
  const payload = {
    source: target.url,
    readAt: body?.readAt ?? new Date(now).toISOString(),
    syncedAt: body?.syncedAt ?? null,
    accounts,
  };
  if (args.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  if (accounts.length === 0) {
    console.log(onlyBest ? "No providers currently have available limit headroom." : "No matching provider limits reported.");
    return;
  }
  for (const a of accounts) {
    const status = a.weeklyExhausted
      ? "[DONE WEEKLY]"
      : a.monthlyExhausted
        ? "[DONE MONTHLY]"
        : a.available
          ? "[AVAILABLE]"
          : "[UNAVAILABLE]";
    const wins = a.windows.length
      ? a.windows.map((w) => `${w.label}: ${w.remainingPercent}% left${w.resetsIn ? ` (resets in ${w.resetsIn})` : ""}`).join(" | ")
      : a.unavailable ?? "No windows";
    console.log(`${status} ${a.label}${a.stale ? " (stale)" : ""} — ${wins}`);
  }
}

async function cmdUsage(args) {
  const target = await loadTarget(args);
  const days = [1, 7, 30, 90].includes(args.days) ? args.days : 7;
  const until = Date.now();
  const since = until - days * 86400000;
  const params = new URLSearchParams({
    days: String(days),
    since: String(since),
    until: String(until),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  });
  if (args.machine) params.set("machine", args.machine);
  const body = await fetchApi(target, `/api/dashboard?${params}`, 30000);
  const summary = {
    source: target.url,
    days,
    costUsd: Number((body?.summary?.costUsd ?? 0).toFixed(2)),
    totalTokens: body?.summary?.totalTokens ?? 0,
    sessions: body?.summary?.sessions ?? 0,
    providers: (body?.providers ?? []).map((p) => ({
      provider: p.provider,
      costUsd: Number((p.costUsd ?? 0).toFixed(2)),
      totalTokens: p.totalTokens ?? 0,
      sessions: p.sessions ?? 0,
    })),
    syncedAt: body?.meta?.syncedAt ?? null,
  };
  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  console.log(`Usage (${days}d): $${summary.costUsd.toFixed(2)} · ${summary.totalTokens.toLocaleString()} tokens · ${summary.sessions} sessions`);
  for (const p of summary.providers) {
    console.log(`  - ${p.provider}: $${p.costUsd.toFixed(2)} (${p.totalTokens.toLocaleString()} tokens, ${p.sessions} sessions)`);
  }
}

function printHelp() {
  console.log(`T3 Code Usage Limits — Agent CLI

Usage:
  node usage-limits.mjs limits [--provider <name>] [--available] [--refresh] [--json]
  node usage-limits.mjs best [--provider <name>] [--json]
  node usage-limits.mjs usage [--days 1|7|30|90] [--json]
  node usage-limits.mjs whoami [--json]
  node usage-limits.mjs configure --url <https://... | http://127.0.0.1:4789>

Environment variables:
  USAGE_DASHBOARD_URL    Self-hosted Cloudflare Worker URL or http://127.0.0.1:4789
  USAGE_DASHBOARD_TOKEN  Read-only Bearer token (ud_lim_... or ud_use_...)`);
}

const args = parseArgs(process.argv.slice(2));
try {
  if (args.command === "configure") await cmdConfigure(args);
  else if (args.command === "whoami") await cmdWhoami(args);
  else if (args.command === "best") await cmdLimits(args, { onlyBest: true });
  else if (args.command === "usage") await cmdUsage(args);
  else if (args.command === "limits") await cmdLimits(args);
  else printHelp();
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exit(1);
}
