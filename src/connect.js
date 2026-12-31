#!/usr/bin/env node
// One-command device pairing: opens the user's dashboard in a browser, waits for
// one-click approval on a temporary loopback callback, then configures sync,
// agent skill, initial snapshot, and background sync service automatically.

import crypto from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { installSkillEverywhere, printSkillResults } from "./skill.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONNECT_TIMEOUT_MS = 5 * 60 * 1000;

function defaultMachineLabel() {
  return os.hostname().replace(/\.local$/i, "").trim().slice(0, 64) || "Machine";
}

export function normalizeDashboardUrl(raw, allowInsecureLocal = false) {
  if (!raw || typeof raw !== "string") {
    throw new Error("Dashboard URL is required, e.g. `gauge connect https://usage.example.com`");
  }
  const trimmed = raw.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const url = new URL(withScheme);
  const isLoopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(allowInsecureLocal && url.protocol === "http:" && isLoopback)) {
    throw new Error("Dashboard URL must use https:// (use --allow-insecure-local only for local testing).");
  }
  if (url.username || url.password) {
    throw new Error("Dashboard URL must not embed credentials.");
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export function buildConnectUrl(dashboardUrl, { port, state, machine, platform = `${process.platform}-${process.arch}` }) {
  const params = new URLSearchParams({
    port: String(port),
    state: String(state),
    machine: String(machine).slice(0, 64),
    platform: String(platform).slice(0, 40),
  });
  return `${dashboardUrl}/#connect?${params.toString()}`;
}

function timingSafeMatch(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function isLoopbackAddress(addr) {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

export function startCallbackServer({ dashboardUrl, expectedState, timeoutMs = CONNECT_TIMEOUT_MS }) {
  let settled = false;
  let resolveTokens;
  let rejectTokens;
  const tokensPromise = new Promise((resolve, reject) => {
    resolveTokens = resolve;
    rejectTokens = reject;
  });

  const server = http.createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    let url;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad request");
      return;
    }

    if (req.method !== "GET" || url.pathname !== "/callback") {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    const state = url.searchParams.get("state") ?? "";
    if (!timingSafeMatch(state, expectedState)) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Invalid or expired pairing state. Return to your terminal and try again.");
      return;
    }

    if (url.searchParams.get("cancelled") === "1") {
      res.writeHead(302, { Location: `${dashboardUrl}/` });
      res.end();
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        server.close();
        rejectTokens(new Error("Device connection was cancelled in the browser."));
      }
      return;
    }

    const syncToken = (url.searchParams.get("sync") ?? "").trim();
    const agentToken = (url.searchParams.get("agent") ?? "").trim();
    if (!syncToken.startsWith("ud_sync_") || !(agentToken.startsWith("ud_lim_") || agentToken.startsWith("ud_use_"))) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Missing or invalid tokens in callback.");
      return;
    }

    // Redirect back to the dashboard immediately so tokens do not linger in the address bar.
    res.writeHead(302, { Location: `${dashboardUrl}/#connected` });
    res.end();

    if (!settled) {
      settled = true;
      clearTimeout(timer);
      server.close();
      resolveTokens({ syncToken, agentToken });
    }
  });

  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      server.close();
      rejectTokens(new Error("Timed out waiting for browser approval (5 minutes). Run `gauge connect` again."));
    }
  }, timeoutMs);
  timer.unref();

  return new Promise((resolve, reject) => {
    server.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        waitForTokens: () => tokensPromise,
        close: () => {
          clearTimeout(timer);
          if (!settled) settled = true;
          return new Promise((done) => server.close(() => done()));
        },
      });
    });
  });
}

function openBrowser(url) {
  try {
    let child;
    if (process.platform === "darwin") {
      child = spawn("open", [url], { detached: true, stdio: "ignore" });
    } else if (process.platform === "win32") {
      // Pass URL via env var so cmd/PowerShell never interprets '&' in query strings.
      child = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", "Start-Process $env:AGENT_GAUGE_OPEN_URL"],
        { detached: true, stdio: "ignore", env: { ...process.env, AGENT_GAUGE_OPEN_URL: url } },
      );
    } else {
      child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    }
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function applyConnectedTokens({
  url,
  syncToken,
  agentToken,
  machineLabel = defaultMachineLabel(),
  allowInsecureLocal = false,
  configDir = null,
  skipSkill = false,
  skipPush = false,
  skipService = false,
  log = (msg) => console.log(msg),
}) {
  const baseEnv = {
    ...process.env,
    ...(configDir ? { USAGE_DASHBOARD_CONFIG_DIR: configDir } : {}),
  };
  for (const key of ["USAGE_SYNC_TOKEN", "USAGE_SYNC_URL", "USAGE_DASHBOARD_TOKEN", "USAGE_DASHBOARD_URL"]) {
    delete baseEnv[key];
  }
  const syncScript = path.join(REPO_ROOT, "src", "sync.js");
  const agentScript = path.join(REPO_ROOT, "skills", "usage-limits", "scripts", "usage-limits.mjs");
  const runNode = (args, env = {}, timeout = 30000) =>
    execFileAsync(process.execPath, args, { cwd: REPO_ROOT, env: { ...baseEnv, ...env }, timeout });

  log("[2/5] Saving sync & agent tokens securely...");
  const syncArgs = [syncScript, "configure", "--url", url, "--label", machineLabel];
  if (allowInsecureLocal) syncArgs.push("--allow-insecure-local");
  await runNode(syncArgs, { USAGE_SYNC_TOKEN: syncToken });
  await runNode([agentScript, "configure", "--url", url], { USAGE_DASHBOARD_TOKEN: agentToken });

  let skillResults = [];
  if (!skipSkill) {
    log("[3/5] Installing usage-limits skill for all agent accounts...");
    skillResults = installSkillEverywhere();
    printSkillResults(skillResults);
  } else {
    log("[3/5] Skipping agent skill installation.");
  }

  if (!skipPush) {
    log("[4/5] Uploading initial usage & limits snapshot...");
    await runNode([syncScript, "push"], {}, 120000);
  } else {
    log("[4/5] Skipping initial snapshot push.");
  }

  let serviceInstalled = false;
  if (!skipService && ["darwin", "linux", "win32"].includes(process.platform)) {
    log("[5/5] Starting background sync service...");
    try {
      await runNode([syncScript, "install-service"]);
      serviceInstalled = true;
    } catch (error) {
      console.error(`Could not start background sync service: ${(error.stderr || error.message).trim().slice(0, 300)}`);
    }
  } else {
    log("[5/5] Skipping background sync service.");
  }

  return { url, machineLabel, skillResults, serviceInstalled };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "--url") args.url = argv[++i];
    else if (tok === "--label" || tok === "--machine") args.label = argv[++i];
    else if (tok === "--no-open") args.noOpen = true;
    else if (tok === "--no-skill") args.noSkill = true;
    else if (tok === "--no-push") args.noPush = true;
    else if (tok === "--no-service") args.noService = true;
    else if (tok === "--allow-insecure-local") args.allowInsecureLocal = true;
    else if (tok === "-h" || tok === "--help") args.help = true;
    else if (!tok.startsWith("-") && !args.url) args.url = tok;
  }
  return args;
}

function printHelp() {
  console.log(`Agent Gauge — Connect this machine to your dashboard

Usage:
  gauge connect <https://your-dashboard> [--label "<machine name>"] [--no-open] [--no-skill] [--no-push] [--no-service]

Opens your dashboard in a browser so you can approve this device in one click.
Tokens are minted automatically and saved securely, the agent skill is installed,
an initial snapshot is pushed, and background sync starts automatically.`);
}

async function cmdConnect(args) {
  if (args.help || !args.url) {
    printHelp();
    if (!args.help) process.exitCode = 1;
    return;
  }
  const url = normalizeDashboardUrl(args.url, Boolean(args.allowInsecureLocal));
  const machineLabel = (args.label || defaultMachineLabel()).trim().slice(0, 64) || "Machine";
  const state = crypto.randomBytes(24).toString("base64url");

  const cb = await startCallbackServer({ dashboardUrl: url, expectedState: state });
  const connectUrl = buildConnectUrl(url, { port: cb.port, state, machine: machineLabel });

  console.log(`[1/5] Opening your browser to approve "${machineLabel}"...`);
  if (!args.noOpen) openBrowser(connectUrl);
  console.log(`  If your browser did not open, visit:\n  ${connectUrl}\n`);
  console.log("  Waiting for approval...");

  const { syncToken, agentToken } = await cb.waitForTokens();
  const result = await applyConnectedTokens({
    url,
    syncToken,
    agentToken,
    machineLabel,
    allowInsecureLocal: Boolean(args.allowInsecureLocal),
    skipSkill: Boolean(args.noSkill),
    skipPush: Boolean(args.noPush),
    skipService: Boolean(args.noService),
  });

  console.log(`\nAll done!`);
  console.log(`  Dashboard: ${result.url}`);
  console.log(`  Machine:   ${result.machineLabel}`);
  console.log(`  Sync:      ${result.serviceInstalled ? "running in background" : "configured (run `gauge sync watch`)"}`);
  console.log(`  Test now:  gauge best`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    await cmdConnect(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
}
