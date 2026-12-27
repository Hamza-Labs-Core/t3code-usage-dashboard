#!/usr/bin/env node
// Local sync client: pushes pre-aggregated, sanitized limits and usage snapshots
// to your self-hosted Cloudflare Usage Dashboard Worker.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { Writable } from "node:stream";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { syncSkillTargets } from "./skill.js";
import { buildSyncPayload } from "./sync-payload.js";

const execFileAsync = promisify(execFile);
const KEYCHAIN_SERVICE = "t3code-usage-dashboard-sync";

function configDir() {
  return path.resolve(
    process.env.USAGE_DASHBOARD_CONFIG_DIR ??
      path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "usage-dashboard"),
  );
}
const configFile = () => path.join(configDir(), "sync.json");

function defaultMachineId() {
  return os.hostname().replace(/\.local$/i, "").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 64) || "machine";
}

function validateUrl(raw, allowInsecureLocal = false) {
  const url = new URL(raw);
  const isLoopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(allowInsecureLocal && url.protocol === "http:" && isLoopback)) {
    throw new Error("Sync URL must use https:// (use --allow-insecure-local only for local wrangler dev).");
  }
  if (url.username || url.password) throw new Error("Sync URL must not embed credentials.");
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

function readSyncConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), "utf8"));
  } catch {
    return null;
  }
}

function writeSyncConfig(data) {
  fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const tmp = `${configFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, configFile());
}

async function loadCredentials(args) {
  const saved = readSyncConfig();
  const rawUrl = args.url || process.env.USAGE_SYNC_URL || saved?.url;
  if (!rawUrl) {
    throw new Error("Not configured. Run `node src/sync.js configure --url https://<your-worker>` or set USAGE_SYNC_URL and USAGE_SYNC_TOKEN.");
  }
  const url = validateUrl(rawUrl, Boolean(args.allowInsecureLocal || saved?.allowInsecureLocal));
  const hostAccount = new URL(url).host;
  const token =
    process.env.USAGE_SYNC_TOKEN ||
    (saved?.tokenStorage === "keychain" ? await readKeychainToken(hostAccount) : saved?.token) ||
    null;
  if (!token) {
    throw new Error("Sync token not found. Re-run `node src/sync.js configure` or set USAGE_SYNC_TOKEN.");
  }
  const machineId = args.machine || process.env.USAGE_SYNC_MACHINE || saved?.machineId || defaultMachineId();
  const machineLabel = args.label || process.env.USAGE_SYNC_LABEL || saved?.machineLabel || machineId;
  return { url, token, machineId, machineLabel };
}

async function readTokenFromPrompt() {
  if (process.env.USAGE_SYNC_TOKEN) return process.env.USAGE_SYNC_TOKEN.trim();
  if (!process.stdin.isTTY) {
    const text = fs.readFileSync(0, "utf8").trim();
    if (!text) throw new Error("Provide sync token via stdin, USAGE_SYNC_TOKEN, or interactive prompt.");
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
    process.stdout.write("Sync token (ud_sync_...): ");
    rl.question("", (answer) => {
      rl.close();
      process.stdout.write("\n");
      const trimmed = answer.trim();
      if (!trimmed) reject(new Error("Token cannot be empty."));
      else resolve(trimmed);
    });
  });
}

async function apiRequest(url, token, { method = "GET", body = null, timeoutMs = 20000 } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(body !== null ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON error body.
  }
  if (!response.ok) {
    throw new Error(parsed?.error ?? `HTTP ${response.status} from ${url}`);
  }
  return parsed;
}

function parseArgs(argv) {
  const command = argv[0] && !argv[0].startsWith("-") ? argv[0] : "help";
  const args = { command };
  for (let i = command === "help" && argv[0]?.startsWith("-") ? 0 : 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--url") args.url = argv[++i];
    else if (token === "--machine") args.machine = argv[++i];
    else if (token === "--label") args.label = argv[++i];
    else if (token === "--days") args.days = argv[++i];
    else if (token === "--limits-only") args.limitsOnly = true;
    else if (token === "--force") args.force = true;
    else if (token === "--limits-interval" || token === "--interval") args.limitsInterval = Number(argv[++i]);
    else if (token === "--usage-interval") args.usageInterval = Number(argv[++i]);
    else if (token === "--allow-insecure-local") args.allowInsecureLocal = true;
    else if (token === "--json") args.json = true;
    else if (token === "-h" || token === "--help") args.command = "help";
  }
  return args;
}

async function cmdConfigure(args) {
  if (!args.url) throw new Error("--url is required, e.g. `node src/sync.js configure --url https://usage.example.com`");
  const url = validateUrl(args.url, Boolean(args.allowInsecureLocal));
  const token = await readTokenFromPrompt();
  const whoami = await apiRequest(`${url}/api/auth/whoami`, token);
  if (whoami?.scope !== "sync") {
    throw new Error(`Token has scope "${whoami?.scope ?? "unknown"}", expected "sync". Create a sync-scoped token in Access.`);
  }
  const machineId = args.machine || defaultMachineId();
  const machineLabel = args.label || machineId;
  const hostAccount = new URL(url).host;
  const inKeychain = await saveKeychainToken(hostAccount, token);
  writeSyncConfig({
    url,
    machineId,
    machineLabel,
    allowInsecureLocal: Boolean(args.allowInsecureLocal),
    tokenStorage: inKeychain ? "keychain" : "file",
    ...(inKeychain ? {} : { token }),
  });
  console.log(`Configured sync client for ${url} (machine: ${machineId}, token stored in ${inKeychain ? "macOS Keychain" : configFile()}).`);
}

async function pushOnce(creds, { limitsOnly = false, days = [1, 7, 30, 90], force = false } = {}) {
  try {
    const installed = syncSkillTargets().filter((r) => r.changed);
    if (installed.length > 0) {
      console.log(
        `[${new Date().toISOString()}] Auto-installed usage-limits skill for: ${installed.flatMap((r) => r.labels).join(", ")}`,
      );
    }
  } catch (error) {
    console.error(`[${new Date().toISOString()}] Skill auto-install check failed: ${error.message}`);
  }
  const payload = await buildSyncPayload({
    machineId: creds.machineId,
    machineLabel: creds.machineLabel,
    includeLimits: true,
    usageDays: limitsOnly ? [] : days,
    force,
  });
  const res = await apiRequest(`${creds.url}/api/sync`, creds.token, {
    method: "POST",
    body: payload,
    timeoutMs: 30000,
  });
  return { res, limitsCount: payload.limits?.length ?? 0, usageDays: Object.keys(payload.usage ?? {}).map(Number) };
}

async function cmdPush(args) {
  const creds = await loadCredentials(args);
  const days = args.days ? args.days.split(",").map(Number) : [1, 7, 30, 90];
  const result = await pushOnce(creds, { limitsOnly: Boolean(args.limitsOnly), days, force: Boolean(args.force) });
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `Synced to ${creds.url} (${creds.machineId}): ${result.limitsCount} limit accounts` +
        (result.usageDays.length ? `, usage windows [${result.usageDays.join(", ")}d]` : " (limits only)") +
        ` at ${result.res.syncedAt}`,
    );
  }
}

async function cmdWatch(args) {
  const creds = await loadCredentials(args);
  const limitsIntervalMs = Math.max(15, Number.isFinite(args.limitsInterval) ? args.limitsInterval : 60) * 1000;
  const usageIntervalMs = Math.max(60, Number.isFinite(args.usageInterval) ? args.usageInterval : 300) * 1000;
  const days = args.days ? args.days.split(",").map(Number) : [1, 7, 30, 90];
  let lastUsagePush = 0;
  let consecutiveFailures = 0;
  let stopped = false;

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      stopped = true;
      console.log("Stopping usage sync daemon.");
      process.exit(0);
    });
  }

  console.log(
    `Watching ${creds.machineId} → ${creds.url} (limits every ${limitsIntervalMs / 1000}s, usage every ${usageIntervalMs / 1000}s)`,
  );

  while (!stopped) {
    const now = Date.now();
    const includeUsage = !args.limitsOnly && (lastUsagePush === 0 || now - lastUsagePush >= usageIntervalMs);
    try {
      const result = await pushOnce(creds, { limitsOnly: !includeUsage, days, force: false });
      consecutiveFailures = 0;
      if (includeUsage) lastUsagePush = Date.now();
      console.log(
        `[${new Date().toISOString()}] Synced ${result.limitsCount} limits` +
          (result.usageDays.length ? ` + usage (${result.usageDays.join(",")}d)` : ""),
      );
    } catch (error) {
      consecutiveFailures += 1;
      console.error(`[${new Date().toISOString()}] Sync failed (attempt ${consecutiveFailures}): ${error.message}`);
    }
    const backoff = consecutiveFailures > 0 ? Math.min(300_000, limitsIntervalMs * 2 ** Math.min(consecutiveFailures - 1, 3)) : limitsIntervalMs;
    const jitter = Math.floor(Math.random() * 3000);
    await new Promise((resolve) => setTimeout(resolve, backoff + jitter));
  }
}

async function cmdStatus(args) {
  const creds = await loadCredentials(args);
  const whoami = await apiRequest(`${creds.url}/api/auth/whoami`, creds.token);
  const out = { url: creds.url, machineId: creds.machineId, machineLabel: creds.machineLabel, remote: whoami };
  if (args.json) console.log(JSON.stringify(out, null, 2));
  else console.log(`Connected to ${creds.url} as "${whoami.name}" (scope: ${whoami.scope}, machines: ${whoami.machineCount}, last sync: ${whoami.lastSyncAt ?? "never"})`);
}

function escapeXml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function cmdInstallService(args) {
  await loadCredentials(args);
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const scriptPath = path.join(repoRoot, "src", "sync.js");
  const extraFlags = [];
  if (Number.isFinite(args.limitsInterval)) extraFlags.push("--limits-interval", String(args.limitsInterval));
  if (Number.isFinite(args.usageInterval)) extraFlags.push("--usage-interval", String(args.usageInterval));
  if (args.limitsOnly) extraFlags.push("--limits-only");

  if (process.platform === "darwin") {
    const label = "local.agent-gauge-sync";
    const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
    const logPath = path.join(os.homedir(), "Library", "Logs", "agent-gauge-sync.log");
    const programArgs = [process.execPath, scriptPath, "watch", ...extraFlags];
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
${programArgs.map((arg) => `    <string>${escapeXml(arg)}</string>`).join("\n")}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(repoRoot)}</string>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(logPath)}</string>
</dict>
</plist>
`;
    fs.mkdirSync(path.dirname(plistPath), { recursive: true });
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.writeFileSync(plistPath, plist, { mode: 0o644 });
    const uid = process.getuid();
    await execFileAsync("launchctl", ["bootout", `gui/${uid}`, plistPath]).catch(() => {});
    await execFileAsync("launchctl", ["bootstrap", `gui/${uid}`, plistPath]);
    await execFileAsync("launchctl", ["kickstart", "-k", `gui/${uid}/${label}`]).catch(() => {});
    console.log(`Installed and started macOS LaunchAgent (${label}). Logs: ${logPath}`);
    return;
  }

  if (process.platform === "linux") {
    const unitDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "systemd", "user");
    const unitPath = path.join(unitDir, "agent-gauge-sync.service");
    const quote = (s) => `"${String(s).replace(/["\\]/g, "\\$&")}"`;
    const execStart = [process.execPath, scriptPath, "watch", ...extraFlags].map(quote).join(" ");
    const unit = `[Unit]
Description=Agent Gauge Cloudflare Sync
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${repoRoot}
ExecStart=${execStart}
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`;
    fs.mkdirSync(unitDir, { recursive: true });
    fs.writeFileSync(unitPath, unit, { mode: 0o644 });
    await execFileAsync("systemctl", ["--user", "daemon-reload"]);
    await execFileAsync("systemctl", ["--user", "enable", "--now", "agent-gauge-sync.service"]);
    console.log(`Installed and started systemd user service (agent-gauge-sync.service).`);
    return;
  }

  if (process.platform === "win32") {
    const taskName = "AgentGaugeSync";
    const quoteWinTaskArg = (value) => {
      const str = String(value);
      if (/["\r\n]/.test(str) || str.endsWith("\\")) {
        throw new Error("Unsupported character in Windows scheduled task argument.");
      }
      return `"${str}"`;
    };
    const tr = [process.execPath, scriptPath, "watch", ...extraFlags].map(quoteWinTaskArg).join(" ");
    await execFileAsync("schtasks.exe", ["/Create", "/F", "/SC", "ONLOGON", "/TN", taskName, "/TR", tr]);
    await execFileAsync("schtasks.exe", ["/Run", "/TN", taskName]).catch(() => {});
    console.log(`Installed and started Windows Scheduled Task (${taskName}).`);
    return;
  }

  throw new Error(`Unsupported platform "${process.platform}". Run \`gauge sync watch\` under your service manager.`);
}

async function cmdUninstallService() {
  if (process.platform === "darwin") {
    const label = "local.agent-gauge-sync";
    const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
    const uid = process.getuid();
    await execFileAsync("launchctl", ["bootout", `gui/${uid}`, plistPath]).catch(() => {});
    if (fs.existsSync(plistPath)) fs.unlinkSync(plistPath);
    console.log(`Removed macOS LaunchAgent (${label}).`);
    return;
  }
  if (process.platform === "linux") {
    const unitDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "systemd", "user");
    const unitPath = path.join(unitDir, "agent-gauge-sync.service");
    await execFileAsync("systemctl", ["--user", "disable", "--now", "agent-gauge-sync.service"]).catch(() => {});
    if (fs.existsSync(unitPath)) fs.unlinkSync(unitPath);
    await execFileAsync("systemctl", ["--user", "daemon-reload"]).catch(() => {});
    console.log("Removed systemd user service (agent-gauge-sync.service).");
    return;
  }
  if (process.platform === "win32") {
    await execFileAsync("schtasks.exe", ["/Delete", "/F", "/TN", "AgentGaugeSync"]).catch(() => {});
    console.log("Removed Windows Scheduled Task (AgentGaugeSync).");
    return;
  }
  throw new Error(`Unsupported platform "${process.platform}".`);
}

function printHelp() {
  console.log(`T3 Code Usage Dashboard — Cloudflare Sync Client

Usage:
  node src/sync.js configure --url <https://...> [--machine <id>] [--label "<name>"]
  node src/sync.js push [--limits-only] [--days 1,7,30,90] [--force] [--json]
  node src/sync.js watch [--interval 60] [--usage-interval 300] [--limits-only]
  node src/sync.js install-service | uninstall-service   (macOS background sync LaunchAgent)
  node src/sync.js status [--json]

Environment variables (optional, override saved config):
  USAGE_SYNC_URL      Self-hosted Cloudflare Worker URL
  USAGE_SYNC_TOKEN    sync-scoped Bearer token (ud_sync_...)
  USAGE_SYNC_MACHINE  Machine identifier
  USAGE_SYNC_LABEL    Display label for this machine`);
}

const args = parseArgs(process.argv.slice(2));
try {
  if (args.command === "configure") await cmdConfigure(args);
  else if (args.command === "push") await cmdPush(args);
  else if (args.command === "watch") await cmdWatch(args);
  else if (args.command === "install-service") await cmdInstallService(args);
  else if (args.command === "uninstall-service") await cmdUninstallService();
  else if (args.command === "status") await cmdStatus(args);
  else printHelp();
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exit(1);
}
