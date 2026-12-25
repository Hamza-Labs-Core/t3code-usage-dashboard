#!/usr/bin/env node
// Agent Gauge self-hosting CLI (Lawh-style single-command Cloudflare lifecycle):
//   gauge host          — login, pick account/host, provision D1, deploy, configure sync + agent skill
//   gauge deploy        — apply pending D1 migrations and redeploy Worker from persistent instance state
//   gauge destroy       — delete Worker + D1 database and remove local instance metadata
//   gauge site deploy   — deploy the public Agent Gauge landing + installer Worker

import crypto from "node:crypto";
import { Resolver } from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { Writable } from "node:stream";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const ITERATIONS = 100000;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CF_DIR = path.join(REPO_ROOT, "cloudflare");
const DEFAULT_NAME = "agent-gauge";

export function instanceStateDir() {
  if (process.env.AGENT_GAUGE_CONFIG_DIR) return path.resolve(process.env.AGENT_GAUGE_CONFIG_DIR);
  if (process.env.USAGE_DASHBOARD_CONFIG_DIR) return path.resolve(process.env.USAGE_DASHBOARD_CONFIG_DIR);
  if (process.env.AGENT_GAUGE_HOME) return path.resolve(process.env.AGENT_GAUGE_HOME);
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "agent-gauge");
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "usage-dashboard");
}

function instanceConfigPath() {
  return path.join(instanceStateDir(), "instance.json");
}

function siteInstanceConfigPath() {
  return path.join(instanceStateDir(), "site-instance.json");
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode });
  if (process.platform !== "win32") fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, filePath);
}

export function hashPassphrase(passphrase) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(passphrase, salt, ITERATIONS, 32, "sha256");
  return `pbkdf2_sha256$${ITERATIONS}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function parseD1Id(text) {
  const raw = String(text ?? "");
  const match =
    /database_id["']?\s*[:=]\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(raw) ??
    /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i.exec(raw);
  return match ? match[1] : null;
}

export function parseWranglerUrl(text) {
  const matches = [...String(text ?? "").matchAll(/https:\/\/[a-z0-9.-]+\.workers\.dev\b/gi)];
  return matches.length > 0 ? matches[matches.length - 1][0].replace(/\/+$/, "") : null;
}

export function parseWhoamiAccounts(text) {
  const accounts = [];
  const seen = new Set();
  for (const line of String(text ?? "").split("\n")) {
    const match = /│\s*(.+?)\s*│\s*([0-9a-f]{32})\s*│/i.exec(line);
    if (!match) continue;
    const name = match[1].trim();
    const id = match[2].toLowerCase();
    if (!name || seen.has(id)) continue;
    seen.add(id);
    accounts.push({ name, id });
  }
  return accounts;
}

export function generateWranglerConfig({ name, accountId, databaseId, databaseName, customDomain = null }) {
  return {
    $schema: "node_modules/wrangler/config-schema.json",
    name,
    ...(accountId ? { account_id: accountId } : {}),
    main: "src/worker.js",
    send_metrics: false,
    compatibility_date: "2026-01-01",
    workers_dev: !customDomain,
    ...(customDomain ? { routes: [{ pattern: customDomain, custom_domain: true }] } : {}),
    assets: {
      directory: "../public",
      binding: "ASSETS",
      run_worker_first: true,
    },
    d1_databases: [
      {
        binding: "DB",
        database_name: databaseName || name,
        database_id: databaseId,
        migrations_dir: "migrations",
      },
    ],
  };
}

async function promptLine(question) {
  if (!process.stdin.isTTY) return "";
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await new Promise((resolve) => rl.question(question, (ans) => resolve(ans.trim())));
  } finally {
    rl.close();
  }
}

async function promptHidden(label) {
  if (!process.stdin.isTTY) {
    return fs.readFileSync(0, "utf8").trim();
  }
  return new Promise((resolve) => {
    // readline clears the current line when it starts, so give it a muted output
    // and print the label ourselves; otherwise the prompt is erased.
    const muted = new Writable({ write: (_chunk, _enc, done) => done() });
    const rl = readline.createInterface({ input: process.stdin, output: muted, terminal: true });
    rl.on("SIGINT", () => {
      rl.close();
      process.stdout.write("\n");
      process.exit(130);
    });
    process.stdout.write(label);
    rl.question("", (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

async function readNewPassphrase() {
  if (process.env.OWNER_PASSPHRASE) {
    const p = process.env.OWNER_PASSPHRASE.trim();
    if (p.length < 12) throw new Error("OWNER_PASSPHRASE must be at least 12 characters.");
    return p;
  }
  const first = await promptHidden("Owner passphrase (min 12 chars): ");
  if (first.length < 12) throw new Error("Passphrase must be at least 12 characters.");
  if (process.stdin.isTTY) {
    const confirm = await promptHidden("Confirm owner passphrase: ");
    if (first !== confirm) throw new Error("Passphrases did not match.");
  }
  return first;
}

function runWrangler(args, { input = null, stream = false, envExtra = {} } = {}) {
  return new Promise((resolve, reject) => {
    const cmd = process.platform === "win32" ? "npx.cmd" : "npx";
    const child = spawn(cmd, ["--yes", "wrangler", ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", ...envExtra },
      stdio: stream && input === null ? ["inherit", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      const s = chunk.toString("utf8");
      stdout += s;
      if (stream) process.stdout.write(s);
    });
    child.stderr?.on("data", (chunk) => {
      const s = chunk.toString("utf8");
      stderr += s;
      if (stream) process.stderr.write(s);
    });
    if (input !== null) {
      child.stdin.write(input);
      child.stdin.end();
    }
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`wrangler ${args[0] ?? ""} failed (exit ${code}): ${(stderr || stdout).trim().slice(0, 500)}`));
    });
  });
}

async function ensureCloudflareLogin() {
  try {
    return await runWrangler(["whoami"]);
  } catch {
    console.log("Not logged into Cloudflare yet — opening wrangler login...");
    const cmd = process.platform === "win32" ? "npx.cmd" : "npx";
    await new Promise((resolve, reject) => {
      const child = spawn(cmd, ["--yes", "wrangler", "login"], {
        cwd: REPO_ROOT,
        env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
        stdio: "inherit",
      });
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`wrangler login failed (exit ${code})`))));
    });
    return await runWrangler(["whoami"]);
  }
}

async function resolveAccountId(whoamiOutput, existingAccountId, flagAccountId) {
  if (flagAccountId?.trim()) return flagAccountId.trim();
  if (process.env.CLOUDFLARE_ACCOUNT_ID?.trim()) return process.env.CLOUDFLARE_ACCOUNT_ID.trim();
  if (existingAccountId) return existingAccountId;
  const accounts = parseWhoamiAccounts(whoamiOutput);
  if (accounts.length === 0) return null;
  if (accounts.length === 1) return accounts[0].id;
  if (!process.stdin.isTTY) {
    throw new Error(
      `Multiple Cloudflare accounts found (${accounts.map((a) => `${a.name}: ${a.id}`).join(", ")}). Pass --account <id> or set CLOUDFLARE_ACCOUNT_ID.`,
    );
  }
  console.log("\nCloudflare accounts:");
  accounts.forEach((a, i) => console.log(`  ${i + 1}. ${a.name} (${a.id})`));
  const choice = await promptLine("Choose account [1]: ");
  const idx = choice ? Number(choice) - 1 : 0;
  if (!Number.isInteger(idx) || idx < 0 || idx >= accounts.length) {
    throw new Error("Invalid account choice.");
  }
  return accounts[idx].id;
}

function normalizeCustomDomain(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!trimmed || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(trimmed)) {
    throw new Error(`Invalid custom domain: "${raw}" (expected e.g. gauge.example.com).`);
  }
  return trimmed;
}

async function ensureDatabaseAndConfig({ name, accountId, customDomain, saved }) {
  const envExtra = accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {};
  const configPath = path.join(CF_DIR, "wrangler.jsonc");
  // A database ID only means something inside the account that owns it.
  const savedMatches = !accountId || !saved?.accountId || saved.accountId === accountId;
  let databaseId = (savedMatches && saved?.databaseId) || null;
  let databaseName = (savedMatches && saved?.databaseName) || name;

  if (!databaseId && fs.existsSync(configPath)) {
    const existing = fs.readFileSync(configPath, "utf8");
    const parsedId = parseD1Id(existing);
    const existingAccount = /"account_id"\s*:\s*"([^"]+)"/.exec(existing)?.[1] ?? null;
    if (parsedId && (!accountId || !existingAccount || existingAccount === accountId)) {
      databaseId = parsedId;
      databaseName = /"database_name"\s*:\s*"([^"]+)"/.exec(existing)?.[1] ?? name;
    }
  }

  if (!databaseId) {
    try {
      const { stdout } = await runWrangler(["d1", "list", "--json"], { envExtra });
      const list = JSON.parse(stdout);
      const found = Array.isArray(list) ? list.find((d) => d?.name === databaseName) : null;
      if (found?.uuid) {
        databaseId = found.uuid;
        console.log(`Reusing existing D1 database "${databaseName}" (${databaseId}).`);
      }
    } catch {
      // Ignore list errors and create fresh DB below.
    }
  }

  if (!databaseId) {
    console.log(`Creating D1 database "${databaseName}"...`);
    const { stdout, stderr } = await runWrangler(["d1", "create", databaseName], { envExtra });
    databaseId = parseD1Id(`${stdout}\n${stderr}`);
    if (!databaseId) throw new Error("Could not parse database_id from wrangler d1 create output.");
  }

  const wranglerObj = generateWranglerConfig({ name, accountId, databaseId, databaseName, customDomain });
  fs.writeFileSync(configPath, JSON.stringify(wranglerObj, null, 2) + "\n", "utf8");
  return { configPath, databaseId, databaseName };
}

// Looking up a brand-new domain too early makes the OS cache "not found" for up to
// 30 minutes, so ask public DNS directly until the record exists.
async function waitForPublicDns(hostname, timeoutMs = 60000) {
  if (!hostname.includes(".") || /^[\d.]+$/.test(hostname)) return;
  const resolver = new Resolver({ timeout: 3000, tries: 1 });
  resolver.setServers(["1.1.1.1", "8.8.8.8"]);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await resolver.resolve4(hostname)).length > 0) return;
    } catch (error) {
      if (error.code !== "ENOTFOUND" && error.code !== "ENODATA") return; // public DNS blocked
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

function healthErrorHint(error, hostname) {
  if (error?.cause?.code !== "ENOTFOUND") return "";
  const flush =
    process.platform === "darwin"
      ? "sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder"
      : process.platform === "win32"
        ? "ipconfig /flushdns"
        : "resolvectl flush-caches";
  return `\nThe Worker is deployed, but this machine cannot look up ${hostname} yet. Clear its DNS cache, then run this setup again:\n  ${flush}`;
}

async function waitForHealth(url, attempts = 8) {
  const { hostname } = new URL(url);
  await waitForPublicDns(hostname);
  let lastError = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(10000) });
      if (res.ok) return await res.json();
      lastError = new Error(`HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  throw new Error(`Worker at ${url} did not become healthy: ${lastError?.message ?? "timeout"}${healthErrorHint(lastError, hostname)}`);
}

function defaultMachineLabel() {
  return os.hostname().replace(/\.local$/i, "") || "Machine";
}

function installSkillInto(source, targetDir) {
  const target = path.join(targetDir, "usage-limits");
  fs.mkdirSync(targetDir, { recursive: true });
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() && path.resolve(path.dirname(target), fs.readlinkSync(target)) === source) {
      return { target, status: "already-installed" };
    }
    return { target, status: "exists" };
  } catch {
    try {
      fs.symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
      return { target, status: "installed" };
    } catch {
      fs.cpSync(source, target, { recursive: true });
      return { target, status: "installed" };
    }
  }
}

function installSkillAllHarnesses() {
  const source = path.join(REPO_ROOT, "skills", "usage-limits");
  const home = os.homedir();
  const dirs = [path.join(home, ".agents", "skills")];
  if (fs.existsSync(path.join(home, ".claude"))) dirs.push(path.join(home, ".claude", "skills"));
  if (fs.existsSync(path.join(home, ".codex"))) dirs.push(path.join(home, ".codex", "skills"));
  return dirs.map((dir) => installSkillInto(source, dir));
}

const TOKEN_PREFIXES = { sync: "ud_sync_", "limits:read": "ud_lim_" };

// Builds a token plus the SQL that registers its hash. Whoever can deploy the Worker can
// already write to its database, so setup needs no owner login; the raw token never leaves this machine.
export function createTokenInsert(name, scope) {
  const prefix = TOKEN_PREFIXES[scope];
  if (!prefix) throw new Error(`Unsupported token scope: ${scope}`);
  const token = `${prefix}${crypto.randomBytes(32).toString("base64url")}`;
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const cleanName = String(name).replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 64) || scope;
  const values = [crypto.randomUUID(), cleanName, scope, hash, token.slice(0, 14), new Date().toISOString()];
  const sql = `INSERT INTO api_tokens (id, name, scope, token_hash, token_prefix, created_at) VALUES (${values.map((v) => `'${v}'`).join(", ")})`;
  return { token, sql };
}

export function hasPassphraseSecret(secretListOutput) {
  return /"name"\s*:\s*"OWNER_PASSPHRASE_HASH"/.test(String(secretListOutput ?? ""));
}

async function passphraseAlreadySet(configPath, envExtra) {
  try {
    const { stdout } = await runWrangler(["secret", "list", "--config", configPath], { envExtra });
    return hasPassphraseSecret(stdout);
  } catch (error) {
    // The Worker does not exist until the first deploy. Anything else is a real failure:
    // guessing "not set" would overwrite an existing passphrase.
    if (/10007|does not exist|not found/i.test(error.message)) return false;
    throw error;
  }
}

// Every step checks whether it is already done, so an interrupted setup can just be run again.
export async function bootstrapRemote({
  url,
  mintToken,
  machineLabel = defaultMachineLabel(),
  allowInsecureLocal = false,
  configDir = null,
  skipSkillInstall = false,
  skipPush = false,
  skipService = false,
} = {}) {
  const cleanUrl = url.replace(/\/+$/, "");
  await waitForHealth(cleanUrl);

  const baseEnv = {
    ...process.env,
    ...(configDir ? { USAGE_DASHBOARD_CONFIG_DIR: configDir } : {}),
  };
  for (const key of ["USAGE_SYNC_TOKEN", "USAGE_SYNC_URL", "USAGE_DASHBOARD_TOKEN", "USAGE_DASHBOARD_URL"]) delete baseEnv[key];
  const syncScript = path.join(REPO_ROOT, "src", "sync.js");
  const agentScript = path.join(REPO_ROOT, "skills", "usage-limits", "scripts", "usage-limits.mjs");
  const runNode = (args, env = {}, timeout = 20000) =>
    execFileAsync(process.execPath, args, { cwd: REPO_ROOT, env: { ...baseEnv, ...env }, timeout });
  const isConnected = async (args, scope) => {
    try {
      const out = JSON.parse((await runNode([...args, "--json"])).stdout);
      return out.url === cleanUrl && (out.remote?.scope ?? out.scope) === scope;
    } catch {
      return false;
    }
  };

  if (await isConnected([syncScript, "status"], "sync")) {
    console.log("Sync access: already set up, skipping.");
  } else {
    console.log("Sync access: creating token...");
    const syncArgs = [syncScript, "configure", "--url", cleanUrl, "--label", machineLabel];
    if (allowInsecureLocal) syncArgs.push("--allow-insecure-local");
    await runNode(syncArgs, { USAGE_SYNC_TOKEN: await mintToken(`${machineLabel} sync`, "sync") });
  }

  if (await isConnected([agentScript, "whoami"], "limits:read")) {
    console.log("Agent access: already set up, skipping.");
  } else {
    console.log("Agent access: creating read-only token...");
    await runNode([agentScript, "configure", "--url", cleanUrl], {
      USAGE_DASHBOARD_TOKEN: await mintToken(`${machineLabel} agent`, "limits:read"),
    });
  }

  const skillResults = skipSkillInstall ? [] : installSkillAllHarnesses();

  if (!skipPush) {
    console.log("Uploading first snapshot...");
    await runNode([syncScript, "push"], {}, 120000);
  }

  let serviceInstalled = false;
  if (!skipService && ["darwin", "linux", "win32"].includes(process.platform)) {
    try {
      await runNode([syncScript, "install-service"]);
      serviceInstalled = true;
    } catch (error) {
      console.error(`Could not start background sync: ${(error.stderr || error.message).trim().slice(0, 300)}`);
    }
  }

  return { url: cleanUrl, machineLabel, skillResults, serviceInstalled };
}

function parseArgs(argv) {
  const command = argv[0] && !argv[0].startsWith("-") ? argv[0] : "help";
  const args = { command };
  for (let i = command === "help" && argv[0]?.startsWith("-") ? 0 : 1; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "--name") args.name = argv[++i];
    else if (tok === "--account") args.account = argv[++i];
    else if (tok === "--domain") args.domain = argv[++i];
    else if (tok === "--url") args.url = argv[++i];
    else if (tok === "--label") args.label = argv[++i];
    else if (tok === "--yes" || tok === "-y") args.yes = true;
    else if (tok === "--reset-passphrase") args.resetPassphrase = true;
    else if (tok === "--no-service") args.noService = true;
    else if (tok === "--no-push") args.noPush = true;
    else if (tok === "--no-skill") args.noSkill = true;
    else if (tok === "-h" || tok === "--help") args.command = "help";
  }
  return args;
}

async function cmdInit(args) {
  const saved = readJsonFile(instanceConfigPath()) ?? {};
  const { stdout: whoamiOut } = await ensureCloudflareLogin();
  const accountId = await resolveAccountId(whoamiOut, saved.accountId, args.account);
  const name = args.name || saved.name || DEFAULT_NAME;
  const label = args.label || defaultMachineLabel();

  let customDomain = args.domain ? normalizeCustomDomain(args.domain) : saved.customDomain ?? null;
  if (!customDomain && !args.yes && process.stdin.isTTY && !saved.url) {
    const mode = (await promptLine('Host — press Enter for workers.dev, or enter a custom domain (e.g. gauge.example.com): ')).trim();
    if (mode && mode.toLowerCase() !== "workers.dev") {
      customDomain = normalizeCustomDomain(mode);
    }
  }

  if (!args.yes && process.stdin.isTTY && !saved.databaseId) {
    console.log(`\nAgent Gauge will create in your Cloudflare account${accountId ? ` (${accountId})` : ""}:`);
    console.log(`  - D1 database: ${name}`);
    console.log(`  - Worker:      ${name} (Static Assets + API, works on Workers Free plan)`);
    console.log(`  - Host:        ${customDomain ? `https://${customDomain}` : `https://${name}.<subdomain>.workers.dev`}`);
    const ok = (await promptLine("\nCreate resources and deploy? [Y/n]: ")).toLowerCase();
    if (ok && ok !== "y" && ok !== "yes") {
      console.log("Cancelled.");
      return;
    }
  }

  const envExtra = accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {};
  const { configPath, databaseId, databaseName } = await ensureDatabaseAndConfig({
    name,
    accountId,
    customDomain,
    saved,
  });

  console.log("Applying D1 migrations...");
  await runWrangler(["d1", "migrations", "apply", databaseName, "--remote", "--config", configPath], {
    envExtra: { ...envExtra, CI: "true" },
  });

  if (!args.resetPassphrase && (await passphraseAlreadySet(configPath, envExtra))) {
    console.log("Owner passphrase: already set, skipping (use --reset-passphrase to change it).");
  } else {
    const passphrase = await readNewPassphrase();
    console.log("Uploading OWNER_PASSPHRASE_HASH secret...");
    await runWrangler(["secret", "put", "OWNER_PASSPHRASE_HASH", "--config", configPath], {
      input: `${hashPassphrase(passphrase)}\n`,
      envExtra,
    });
  }

  console.log("Deploying Worker...");
  const { stdout, stderr } = await runWrangler(["deploy", "--config", configPath], { stream: true, envExtra });
  const deployedUrl =
    args.url ||
    (customDomain ? `https://${customDomain}` : null) ||
    parseWranglerUrl(`${stdout}\n${stderr}`);
  if (!deployedUrl) {
    throw new Error("Deployed Worker, but could not detect its URL. Re-run with --url https://<your-worker-host>.");
  }

  writeJsonAtomic(instanceConfigPath(), {
    name,
    accountId: accountId ?? null,
    databaseName,
    databaseId,
    customDomain,
    url: deployedUrl,
    updatedAt: new Date().toISOString(),
  });

  console.log(`\nConfiguring local sync + agent skill for ${deployedUrl}...`);
  const result = await bootstrapRemote({
    url: deployedUrl,
    mintToken: async (tokenName, scope) => {
      const { token, sql } = createTokenInsert(tokenName, scope);
      await runWrangler(["d1", "execute", databaseName, "--remote", "--yes", "--config", configPath, "--command", sql], { envExtra });
      return token;
    },
    machineLabel: label,
    skipSkillInstall: Boolean(args.noSkill),
    skipPush: Boolean(args.noPush),
    skipService: Boolean(args.noService),
  });

  console.log(`\nDone!`);
  console.log(`  Dashboard:   ${result.url}`);
  console.log(`  Sync:        ${result.serviceInstalled ? "running in background service" : "configured (run `gauge sync watch`)"}`);
  console.log(`  Agent skill: ${result.skillResults.length ? result.skillResults.map((s) => s.target).join(", ") : "skipped"}`);
  console.log(`  Test now:    gauge best`);
}

async function cmdDeploy(args) {
  const saved = readJsonFile(instanceConfigPath());
  const configPath = path.join(CF_DIR, "wrangler.jsonc");
  let accountId = args.account || process.env.CLOUDFLARE_ACCOUNT_ID || saved?.accountId || null;
  let dbName = saved?.databaseName || DEFAULT_NAME;

  if (saved?.databaseId) {
    const wranglerObj = generateWranglerConfig({
      name: saved.name || DEFAULT_NAME,
      accountId,
      databaseId: saved.databaseId,
      databaseName: saved.databaseName || saved.name || DEFAULT_NAME,
      customDomain: saved.customDomain ?? null,
    });
    fs.writeFileSync(configPath, JSON.stringify(wranglerObj, null, 2) + "\n", "utf8");
  } else if (fs.existsSync(configPath)) {
    const existing = fs.readFileSync(configPath, "utf8");
    dbName = /"database_name"\s*:\s*"([^"]+)"/.exec(existing)?.[1] ?? DEFAULT_NAME;
    accountId ??= /"account_id"\s*:\s*"([^"]+)"/.exec(existing)?.[1] ?? null;
  } else {
    throw new Error("No Agent Gauge Cloudflare instance found. Run `gauge host` first.");
  }

  const envExtra = accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {};
  await runWrangler(["d1", "migrations", "apply", dbName, "--remote", "--config", configPath], {
    envExtra: { ...envExtra, CI: "true" },
  });
  await runWrangler(["deploy", "--config", configPath], { stream: true, envExtra });
}

async function cmdDestroy(args) {
  const saved = readJsonFile(instanceConfigPath());
  if (!saved?.name) throw new Error("No saved Agent Gauge Cloudflare instance found.");
  if (!args.yes && process.stdin.isTTY) {
    const ans = (await promptLine(`Delete Worker "${saved.name}" and D1 database "${saved.databaseName}"? [y/N]: `)).toLowerCase();
    if (ans !== "y" && ans !== "yes") {
      console.log("Cancelled.");
      return;
    }
  }
  const envExtra = saved.accountId ? { CLOUDFLARE_ACCOUNT_ID: saved.accountId } : {};
  await runWrangler(["delete", saved.name, "--force"], { envExtra, stream: true }).catch((e) => console.error(e.message));
  if (saved.databaseName) {
    await runWrangler(["d1", "delete", saved.databaseName, "--skip-confirmation"], { envExtra, stream: true }).catch((e) => console.error(e.message));
  }
  if (fs.existsSync(instanceConfigPath())) fs.unlinkSync(instanceConfigPath());
  console.log("Destroyed Cloudflare instance and cleared local instance metadata.");
}

async function cmdSite(rest) {
  const sub = rest[0] && !rest[0].startsWith("-") ? rest[0] : "deploy";
  const args = parseArgs(["site", ...rest.slice(sub === rest[0] ? 1 : 0)]);
  const siteDir = path.join(REPO_ROOT, "site");
  const sitePublic = path.join(siteDir, "public");
  const configPath = path.join(siteDir, "wrangler.jsonc");
  const saved = readJsonFile(siteInstanceConfigPath()) ?? {};

  fs.mkdirSync(sitePublic, { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, "install.sh"), path.join(sitePublic, "install.sh"));
  fs.copyFileSync(path.join(REPO_ROOT, "install.ps1"), path.join(sitePublic, "install.ps1"));
  fs.copyFileSync(path.join(REPO_ROOT, "skills", "usage-limits", "SKILL.md"), path.join(sitePublic, "SKILL.md"));

  if (sub === "dev") {
    if (!fs.existsSync(configPath)) fs.copyFileSync(path.join(siteDir, "wrangler.example.jsonc"), configPath);
    await runWrangler(["dev", "--config", configPath], { stream: true });
    return;
  }
  if (sub !== "deploy") {
    console.log("Usage: gauge site deploy [--account <id>] [--name <worker>] [--domain <host>] | dev");
    return;
  }

  const { stdout: whoamiOut } = await ensureCloudflareLogin();
  const accountId = await resolveAccountId(whoamiOut, saved.accountId, args.account);
  const name = args.name || saved.name || "agent-gauge-site";
  let customDomain = args.domain ? normalizeCustomDomain(args.domain) : saved.customDomain ?? null;
  if (!customDomain && !args.yes && process.stdin.isTTY && !saved.url) {
    const mode = (await promptLine('Site host — press Enter for workers.dev, or enter a custom domain (e.g. gauge.hamzalabs.dev): ')).trim();
    if (mode && mode.toLowerCase() !== "workers.dev") customDomain = normalizeCustomDomain(mode);
  }

  const template = JSON.parse(fs.readFileSync(path.join(siteDir, "wrangler.example.jsonc"), "utf8"));
  const siteWrangler = {
    ...template,
    name,
    ...(accountId ? { account_id: accountId } : {}),
    send_metrics: false,
    workers_dev: !customDomain,
    ...(customDomain ? { routes: [{ pattern: customDomain, custom_domain: true }] } : {}),
  };
  fs.writeFileSync(configPath, JSON.stringify(siteWrangler, null, 2) + "\n", "utf8");

  const envExtra = accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {};
  const { stdout, stderr } = await runWrangler(["deploy", "--config", configPath], { stream: true, envExtra });
  const deployedUrl = (customDomain ? `https://${customDomain}` : null) || parseWranglerUrl(`${stdout}\n${stderr}`);

  writeJsonAtomic(siteInstanceConfigPath(), {
    name,
    accountId: accountId ?? null,
    customDomain,
    url: deployedUrl,
    updatedAt: new Date().toISOString(),
  });

  if (deployedUrl) {
    console.log(`\nAgent Gauge landing site live at: ${deployedUrl}`);
    console.log(`  macOS / Linux: curl -fsSL ${deployedUrl}/install.sh | bash`);
    console.log(`  Windows:       irm ${deployedUrl}/install.ps1 | iex`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  try {
    if (args.command === "init") {
      await cmdInit(args);
    } else if (args.command === "deploy") {
      await cmdDeploy(args);
    } else if (args.command === "destroy") {
      await cmdDestroy(args);
    } else if (args.command === "site") {
      await cmdSite(process.argv.slice(3));
    } else if (args.command === "hash-passphrase") {
      const passphrase = await promptHidden("Owner passphrase (min 12 chars): ");
      if (passphrase.length < 12) throw new Error("Passphrase must be at least 12 characters.");
      console.log(hashPassphrase(passphrase));
    } else if (args.command === "generate-sync-token") {
      const raw = `ud_sync_${crypto.randomBytes(32).toString("base64url")}`;
      const hash = crypto.createHash("sha256").update(raw).digest("hex");
      console.log(JSON.stringify({ token: raw, sha256: hash }, null, 2));
    } else {
      console.log(`Agent Gauge — Cloudflare self-hosting CLI

Commands:
  gauge host [--account <id> --name <worker> --domain <host> --label "<machine>" --reset-passphrase]
  gauge deploy
  gauge destroy
  gauge site deploy [--account <id> --domain <host>]
  npm run cf:hash-passphrase
  npm run cf:sync-token`);
    }
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
}
