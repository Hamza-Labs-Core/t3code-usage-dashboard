import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import worker, { hashPassphrase, verifyPassphrase } from "../cloudflare/src/worker.js";
import siteWorker from "../site/src/worker.js";
import {
  bootstrapRemote,
  createTokenInsert,
  generateWranglerConfig,
  hasPassphraseSecret,
  hashPassphrase as cliHashPassphrase,
  parseD1Id,
  parseWhoamiAccounts,
  parseWranglerUrl,
} from "../src/cf-setup.js";
import { assertNoSecretLeaks, sanitizeAccountLimit } from "../src/sync-payload.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(repoRoot, "cloudflare/migrations");
const migrationSql = fs.readdirSync(migrationsDir).sort().map((f) => fs.readFileSync(path.join(migrationsDir, f), "utf8")).join("\n");

function makeD1Adapter() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(migrationSql);

  const wrap = (sql, params = []) => ({
    bind(...nextParams) {
      return wrap(sql, nextParams);
    },
    async first() {
      const row = db.prepare(sql).get(...params);
      return row ?? null;
    },
    async all() {
      return { results: db.prepare(sql).all(...params) };
    },
    async run() {
      db.prepare(sql).run(...params);
      return { success: true };
    },
    _exec() {
      return db.prepare(sql).run(...params);
    },
  });

  return {
    db,
    D1: {
      prepare: (sql) => wrap(sql),
      async batch(stmts) {
        db.exec("BEGIN");
        try {
          const out = stmts.map((s) => {
            s._exec();
            return { success: true };
          });
          db.exec("COMMIT");
          return out;
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      },
    },
  };
}

async function createTestEnv(passphrase = "correct-horse-battery-staple") {
  const { db, D1 } = makeD1Adapter();
  const hash = await hashPassphrase(passphrase);
  const env = {
    DB: D1,
    OWNER_PASSPHRASE_HASH: hash,
    ASSETS: {
      async fetch(req) {
        return new Response("<!doctype html><html><body>OK</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    },
  };
  return { env, db };
}

async function callWorker(env, pathname, { method = "GET", headers = {}, body = null } = {}) {
  const url = `https://usage.example.com${pathname}`;
  const req = new Request(url, {
    method,
    headers: {
      ...(body !== null ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== null ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON response.
  }
  return { res, status: res.status, headers: res.headers, text, json };
}

test("PBKDF2 passphrase hashing and verification", async () => {
  const hash = await hashPassphrase("my-strong-selfhosted-passphrase");
  assert.ok(hash.startsWith("pbkdf2_sha256$100000$"));
  assert.equal(await verifyPassphrase("my-strong-selfhosted-passphrase", hash), true);
  assert.equal(await verifyPassphrase("wrong-passphrase", hash), false);
});

test("fail-closed auth, CSRF protection, rate limiting, and session lifecycle", async () => {
  const { env } = await createTestEnv("super-secret-passphrase-2026");

  // Unauthenticated data routes must fail closed with 401
  assert.equal((await callWorker(env, "/api/limits")).status, 401);
  assert.equal((await callWorker(env, "/api/dashboard?days=7")).status, 401);
  assert.equal((await callWorker(env, "/api/tokens")).status, 401);
  assert.equal((await callWorker(env, "/api/machines")).status, 401);
  assert.equal((await callWorker(env, "/api/sync", { method: "POST", body: {} })).status, 401);

  // /api/auth/status leaks no machine count when unauthenticated
  const st0 = await callWorker(env, "/api/auth/status");
  assert.equal(st0.status, 200);
  assert.equal(st0.json.authenticated, false);
  assert.equal(st0.json.machineCount, undefined);

  // Cross-site login blocked by CSRF check
  const csrfLogin = await callWorker(env, "/api/auth/login", {
    method: "POST",
    headers: { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
    body: { passphrase: "super-secret-passphrase-2026" },
  });
  assert.equal(csrfLogin.status, 403);

  // Wrong passphrase fails and rate-limits after 10 attempts
  for (let i = 0; i < 10; i += 1) {
    const fail = await callWorker(env, "/api/auth/login", {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.42" },
      body: { passphrase: "nope" },
    });
    assert.equal(fail.status, 401);
  }
  const limited = await callWorker(env, "/api/auth/login", {
    method: "POST",
    headers: { "CF-Connecting-IP": "198.51.100.42" },
    body: { passphrase: "super-secret-passphrase-2026" },
  });
  assert.equal(limited.status, 429);

  // Valid login from clean IP sets __Host-usage_session HttpOnly Secure cookie
  const okLogin = await callWorker(env, "/api/auth/login", {
    method: "POST",
    headers: { "CF-Connecting-IP": "198.51.100.99" },
    body: { passphrase: "super-secret-passphrase-2026" },
  });
  assert.equal(okLogin.status, 200);
  const setCookie = okLogin.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /^__Host-usage_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);
  const cookie = setCookie.split(";")[0];

  // Authenticated status works
  const st1 = await callWorker(env, "/api/auth/status", { headers: { Cookie: cookie } });
  assert.equal(st1.json.authenticated, true);
  assert.equal(st1.json.machineCount, 0);

  // Cross-site mutation with owner cookie blocked by CSRF
  const csrfMut = await callWorker(env, "/api/tokens", {
    method: "POST",
    headers: { Cookie: cookie, Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
    body: { name: "bad", scope: "sync" },
  });
  assert.equal(csrfMut.status, 403);

  // Logout invalidates session immediately
  const logout = await callWorker(env, "/api/auth/logout", { method: "POST", headers: { Cookie: cookie } });
  assert.equal(logout.status, 200);
  assert.equal((await callWorker(env, "/api/limits", { headers: { Cookie: cookie } })).status, 401);
});

test("strict scope isolation, secret-leak rejection, multi-machine merge, renewals, and revocation", async () => {
  const { env } = await createTestEnv("owner-passphrase-123456");
  const login = await callWorker(env, "/api/auth/login", {
    method: "POST",
    body: { passphrase: "owner-passphrase-123456" },
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];

  // Create three scoped tokens: sync, limits:read, usage:read
  const syncTok = (await callWorker(env, "/api/tokens", {
    method: "POST",
    headers: { Cookie: cookie },
    body: { name: "Mac sync", scope: "sync" },
  })).json;
  const limTok = (await callWorker(env, "/api/tokens", {
    method: "POST",
    headers: { Cookie: cookie },
    body: { name: "Agent limits", scope: "limits:read" },
  })).json;
  const useTok = (await callWorker(env, "/api/tokens", {
    method: "POST",
    headers: { Cookie: cookie },
    body: { name: "Agent usage", scope: "usage:read" },
  })).json;

  assert.ok(syncTok.token.startsWith("ud_sync_"));
  assert.ok(limTok.token.startsWith("ud_lim_"));
  assert.ok(useTok.token.startsWith("ud_use_"));

  // Scope isolation checks:
  // - Owner cookie CANNOT call /api/sync
  assert.equal((await callWorker(env, "/api/sync", { method: "POST", headers: { Cookie: cookie }, body: { machineId: "m1", limits: [] } })).status, 403);
  // - sync token CANNOT read /api/limits, /api/dashboard, or /api/tokens
  assert.equal((await callWorker(env, "/api/limits", { headers: { Authorization: `Bearer ${syncTok.token}` } })).status, 403);
  assert.equal((await callWorker(env, "/api/dashboard?days=7", { headers: { Authorization: `Bearer ${syncTok.token}` } })).status, 403);
  assert.equal((await callWorker(env, "/api/tokens", { headers: { Authorization: `Bearer ${syncTok.token}` } })).status, 403);
  // - limits:read token CANNOT call /api/sync, /api/dashboard, /api/renewals, or /api/tokens
  assert.equal((await callWorker(env, "/api/sync", { method: "POST", headers: { Authorization: `Bearer ${limTok.token}` }, body: { machineId: "m1", limits: [] } })).status, 403);
  assert.equal((await callWorker(env, "/api/dashboard?days=7", { headers: { Authorization: `Bearer ${limTok.token}` } })).status, 403);
  assert.equal((await callWorker(env, "/api/renewals", { method: "PUT", headers: { Authorization: `Bearer ${limTok.token}` }, body: { accountId: "t3:codex", date: "2027-01-15" } })).status, 403);
  assert.equal((await callWorker(env, "/api/tokens", { headers: { Authorization: `Bearer ${limTok.token}` } })).status, 403);
  // - usage:read token CANNOT call /api/sync or /api/tokens
  assert.equal((await callWorker(env, "/api/sync", { method: "POST", headers: { Authorization: `Bearer ${useTok.token}` }, body: { machineId: "m1", limits: [] } })).status, 403);
  assert.equal((await callWorker(env, "/api/tokens", { headers: { Authorization: `Bearer ${useTok.token}` } })).status, 403);

  // Secret-leak rejection (both client helper and Worker HTTP 422)
  assert.throws(() => assertNoSecretLeaks({ note: "ya29.a0AfH6SMC_fake_google_oauth_token_value" }));
  const leakRes = await callWorker(env, "/api/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${syncTok.token}` },
    body: { machineId: "mac", limits: [{ id: "t3:claude", label: "sk-ant-api03-1234567890abcdef" }] },
  });
  assert.equal(leakRes.status, 422);

  // Multi-machine sync: Mac has unavailable Antigravity + exhausted Claude; VPS has live Antigravity + active Codex
  const futureSoon = new Date(Date.now() + 24 * 3600000).toISOString();
  const futureLater = new Date(Date.now() + 72 * 3600000).toISOString();

  const pushMac = await callWorker(env, "/api/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${syncTok.token}` },
    body: {
      machineId: "mac-studio",
      machineLabel: "Mac Studio",
      platform: "darwin-arm64",
      limits: [
        sanitizeAccountLimit({
          id: "t3:antigravity",
          provider: "antigravity",
          label: "Antigravity",
          checkedAt: new Date().toISOString(),
          windows: [],
          unavailable: { reason: "unsupported", message: "Sign in with Google." },
        }),
        sanitizeAccountLimit({
          id: "t3:claudeAgent",
          provider: "claude",
          label: "Claude",
          checkedAt: new Date().toISOString(),
          windows: [{ id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 100, resetsAt: futureSoon }],
        }),
      ],
      usage: {
        7: {
          summary: { totals: { uncachedInputTokens: 100, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 50, reasoningTokens: 0 }, totalTokens: 150, costUsd: 1.5, cacheSavingsUsd: 0, categoryCostUsd: { input: 1, cacheRead: 0, cacheWrite: 0, output: 0.5 }, records: 2, sessions: 1, unpricedTokens: 0, costSource: "priced" },
          providers: [{ provider: "claude", multiAccount: false, accounts: [], totals: { uncachedInputTokens: 100, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 50, reasoningTokens: 0 }, totalTokens: 150, costUsd: 1.5, cacheSavingsUsd: 0, categoryCostUsd: { input: 1, cacheRead: 0, cacheWrite: 0, output: 0.5 }, records: 2, sessions: 1, unpricedTokens: 0, costSource: "priced" }],
          models: [],
          trend: [],
          accountTrend: [],
          sources: [],
          meta: { sinceMs: Date.now() - 7 * 86400000, untilMs: Date.now(), timeZone: "UTC", recordsScanned: 2 },
        },
      },
    },
  });
  assert.equal(pushMac.status, 200);

  const pushVps = await callWorker(env, "/api/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${syncTok.token}` },
    body: {
      machineId: "vps-1",
      machineLabel: "VPS",
      platform: "linux-x64",
      limits: [
        sanitizeAccountLimit({
          id: "t3:antigravity",
          provider: "antigravity",
          label: "Antigravity",
          checkedAt: new Date().toISOString(),
          windows: [{ id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: 30, resetsAt: futureLater }],
        }),
        sanitizeAccountLimit({
          id: "t3:codex",
          provider: "codex",
          label: "Codex",
          checkedAt: new Date().toISOString(),
          windows: [{ id: "primary", label: "Weekly", kind: "weekly", usedPercent: 20, resetsAt: futureSoon }],
        }),
      ],
    },
  });
  assert.equal(pushVps.status, 200);

  // Agent with limits:read gets merged, sorted limits (Codex soonest -> Antigravity from VPS -> exhausted Claude bottom)
  const limRes = await callWorker(env, "/api/limits", { headers: { Authorization: `Bearer ${limTok.token}` } });
  assert.equal(limRes.status, 200);
  assert.deepEqual(
    limRes.json.limits.map((a) => a.id),
    ["t3:codex", "t3:antigravity", "t3:claudeAgent"],
  );
  assert.equal(limRes.json.limits[1].windows.length, 1);

  // Agent with usage:read can read /api/dashboard and /api/widget (including spend)
  const dashRes = await callWorker(env, "/api/dashboard?days=7", { headers: { Authorization: `Bearer ${useTok.token}` } });
  assert.equal(dashRes.status, 200);
  assert.equal(dashRes.json.summary.costUsd, 1.5);

  const widgetUse = await callWorker(env, "/api/widget", { headers: { Authorization: `Bearer ${useTok.token}` } });
  assert.equal(widgetUse.status, 200);
  assert.equal(widgetUse.json.mode, "cloudflare");
  assert.equal(widgetUse.json.limits[0].id, "t3:codex");
  assert.equal(widgetUse.json.limits[0].primaryRemainingPercent, 80);
  assert.equal(widgetUse.json.spend.weekUsd, 1.5);

  // Agent with limits:read can read /api/widget, with spend strictly omitted (null)
  const widgetLim = await callWorker(env, "/api/widget", { headers: { Authorization: `Bearer ${limTok.token}` } });
  assert.equal(widgetLim.status, 200);
  assert.equal(widgetLim.json.spend, null);
  assert.equal(widgetLim.json.limits.length, 3);

  // sync token is rejected from /api/widget
  assert.equal((await callWorker(env, "/api/widget", { headers: { Authorization: `Bearer ${syncTok.token}` } })).status, 403);

  // Owner can set renewal override
  const renRes = await callWorker(env, "/api/renewals", {
    method: "PUT",
    headers: { Cookie: cookie },
    body: { accountId: "t3:codex", date: "2027-02-15", cadence: "monthly" },
  });
  assert.equal(renRes.status, 200);
  assert.equal(renRes.json.limits.find((a) => a.id === "t3:codex")?.renewal?.date, "2027-02-15");

  // Revoking limits:read token immediately blocks it
  const rev = await callWorker(env, `/api/tokens/${limTok.meta.id}`, { method: "DELETE", headers: { Cookie: cookie } });
  assert.equal(rev.status, 200);
  assert.equal((await callWorker(env, "/api/limits", { headers: { Authorization: `Bearer ${limTok.token}` } })).status, 401);
});

test("agent skill CLI (usage-limits.mjs) works end-to-end against HTTP server wrapping Worker", async () => {
  const { env } = await createTestEnv("skill-test-passphrase-2026");
  const login = await callWorker(env, "/api/auth/login", {
    method: "POST",
    body: { passphrase: "skill-test-passphrase-2026" },
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const syncTok = (await callWorker(env, "/api/tokens", {
    method: "POST",
    headers: { Cookie: cookie },
    body: { name: "sync", scope: "sync" },
  })).json.token;
  const limTok = (await callWorker(env, "/api/tokens", {
    method: "POST",
    headers: { Cookie: cookie },
    body: { name: "agent", scope: "limits:read" },
  })).json.token;

  await callWorker(env, "/api/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${syncTok}` },
    body: {
      machineId: "test-mac",
      limits: [
        { id: "t3:codex", provider: "codex", label: "Codex", checkedAt: new Date().toISOString(), windows: [{ id: "primary", label: "Weekly", kind: "weekly", usedPercent: 25, resetsAt: new Date(Date.now() + 3600000 * 12).toISOString() }] },
        { id: "t3:claudeAgent", provider: "claude", label: "Claude", checkedAt: new Date().toISOString(), windows: [{ id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 100, resetsAt: new Date(Date.now() + 3600000 * 5).toISOString() }] },
        { id: "kimi:default", provider: "kimi", label: "Kimi Code", checkedAt: new Date().toISOString(), windows: [{ id: "session", label: "5-hour", kind: "session", usedPercent: 0, resetsAt: new Date(Date.now() + 3600000 * 4).toISOString() }, { id: "monthly", label: "Monthly", kind: "monthly", usedPercent: 100, resetsAt: new Date(Date.now() + 86400000 * 8).toISOString() }] },
      ],
    },
  });

  // Expose worker over loopback HTTP for CLI execution
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const wReq = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: req.headers,
      ...(body && !["GET", "HEAD"].includes(req.method) ? { body } : {}),
    });
    const wRes = await worker.fetch(wReq, env);
    res.writeHead(wRes.status, Object.fromEntries(wRes.headers.entries()));
    res.end(Buffer.from(await wRes.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const script = path.join(repoRoot, "skills/usage-limits/scripts/usage-limits.mjs");
    const envVars = {
      ...process.env,
      USAGE_DASHBOARD_URL: `http://127.0.0.1:${port}`,
      USAGE_DASHBOARD_TOKEN: limTok,
    };
    const { stdout: bestOut } = await execFileAsync(process.execPath, [script, "best", "--json"], { env: envVars, encoding: "utf8" });
    const best = JSON.parse(bestOut);
    assert.equal(best.accounts.length, 1);
    assert.equal(best.accounts[0].id, "t3:codex");
    assert.equal(best.accounts[0].windows[0].remainingPercent, 75);

    const { stdout: whoOut } = await execFileAsync(process.execPath, [script, "whoami", "--json"], { env: envVars, encoding: "utf8" });
    const who = JSON.parse(whoOut);
    assert.equal(who.scope, "limits:read");
    assert.equal(who.machineCount, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("cf-setup bootstrapRemote mints tokens without the passphrase, configures both CLIs, and skips finished steps on rerun", async () => {
  assert.equal(parseD1Id('database_id = "12345678-1234-1234-1234-123456789abc"'), "12345678-1234-1234-1234-123456789abc");
  assert.equal(parseWranglerUrl("Published\n  https://agent-gauge.example.workers.dev\n"), "https://agent-gauge.example.workers.dev");
  assert.ok(cliHashPassphrase("bootstrap-passphrase-2026").startsWith("pbkdf2_sha256$100000$"));
  const accounts = parseWhoamiAccounts(
    "│ Hamza Labs │ 5bfa633e586101b62b64f98478fe5eb9 │\n│ Personal   │ 0e4b6e7f9faf280c3c9bf95995edc64f │",
  );
  assert.equal(accounts.length, 2);
  assert.equal(accounts[0].name, "Hamza Labs");
  const customCfg = generateWranglerConfig({
    name: "agent-gauge",
    accountId: accounts[0].id,
    databaseId: "12345678-1234-1234-1234-123456789abc",
    databaseName: "agent-gauge",
    customDomain: "gauge.hamzalabs.dev",
  });
  assert.equal(customCfg.account_id, "5bfa633e586101b62b64f98478fe5eb9");
  assert.equal(customCfg.workers_dev, false);
  assert.deepEqual(customCfg.routes, [{ pattern: "gauge.hamzalabs.dev", custom_domain: true }]);

  const { env } = await createTestEnv("bootstrap-passphrase-2026");
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const wReq = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: req.headers,
      ...(body && !["GET", "HEAD"].includes(req.method) ? { body } : {}),
    });
    const wRes = await worker.fetch(wReq, env);
    res.writeHead(wRes.status, Object.fromEntries(wRes.headers.entries()));
    res.end(Buffer.from(await wRes.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-gauge-cfg-"));
  try {
    assert.equal(hasPassphraseSecret('[{ "name": "OWNER_PASSPHRASE_HASH", "type": "secret_text" }]'), true);
    assert.equal(hasPassphraseSecret("[]"), false);
    const minted = [];
    const setupOptions = {
      url: `http://127.0.0.1:${port}`,
      mintToken: async (name, scope) => {
        const { token, sql } = createTokenInsert(`${name}'); DROP TABLE api_tokens;--`, scope);
        await env.DB.prepare(sql).run();
        minted.push(scope);
        return token;
      },
      machineLabel: "Test Box",
      allowInsecureLocal: true,
      configDir: tmpConfigDir,
      skipSkillInstall: true,
      skipPush: true,
      skipService: true,
    };
    const result = await bootstrapRemote(setupOptions);
    assert.equal(result.machineLabel, "Test Box");
    assert.deepEqual(minted, ["sync", "limits:read"]);
    await bootstrapRemote(setupOptions);
    assert.deepEqual(minted, ["sync", "limits:read"], "a rerun must reuse working tokens");

    const cleanEnv = { ...process.env, USAGE_DASHBOARD_CONFIG_DIR: tmpConfigDir };
    delete cleanEnv.USAGE_SYNC_TOKEN;
    delete cleanEnv.USAGE_SYNC_URL;
    delete cleanEnv.USAGE_DASHBOARD_TOKEN;
    delete cleanEnv.USAGE_DASHBOARD_URL;

    const { stdout: syncOut } = await execFileAsync(
      process.execPath,
      [path.join(repoRoot, "src/sync.js"), "status", "--json"],
      { env: cleanEnv, encoding: "utf8" },
    );
    assert.equal(JSON.parse(syncOut).remote.scope, "sync");

    const { stdout: agentOut } = await execFileAsync(
      process.execPath,
      [path.join(repoRoot, "skills/usage-limits/scripts/usage-limits.mjs"), "whoami", "--json"],
      { env: cleanEnv, encoding: "utf8" },
    );
    assert.equal(JSON.parse(agentOut).scope, "limits:read");
  } finally {
    fs.rmSync(tmpConfigDir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
});

test("landing site Worker serves Juice landing page, installers with dynamic origin, and skill doc", async () => {
  const indexHtml = fs.readFileSync(path.join(repoRoot, "site/public/index.html"), "utf8");
  const installSh = fs.readFileSync(path.join(repoRoot, "install.sh"), "utf8");
  const installPs1 = fs.readFileSync(path.join(repoRoot, "install.ps1"), "utf8");
  const skillMd = fs.readFileSync(path.join(repoRoot, "skills/usage-limits/SKILL.md"), "utf8");
  const siteEnv = {
    ASSETS: {
      async fetch(req) {
        const p = new URL(req.url).pathname;
        if (p === "/" || p === "/index.html") return new Response(indexHtml, { headers: { "Content-Type": "text/html; charset=utf-8" } });
        if (p === "/install.sh") return new Response(installSh);
        if (p === "/install.ps1") return new Response(installPs1);
        if (p === "/SKILL.md") return new Response(skillMd);
        return new Response("Not found", { status: 404 });
      },
    },
  };

  const health = await siteWorker.fetch(new Request("https://gauge.example.com/health"), siteEnv);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).service, "agent-gauge-site");

  const shRes = await siteWorker.fetch(new Request("https://gauge.example.com/install.sh"), siteEnv);
  assert.equal(shRes.status, 200);
  const shText = await shRes.text();
  assert.ok(shText.includes("https://gauge.example.com/install.sh"));
  assert.ok(!shText.includes("https://<your-site>"));

  const psRes = await siteWorker.fetch(new Request("https://gauge.example.com/install.ps1"), siteEnv);
  assert.equal(psRes.status, 200);
  assert.ok((await psRes.text()).includes("https://gauge.example.com/install.ps1"));

  const skillRes = await siteWorker.fetch(new Request("https://gauge.example.com/skill"), siteEnv);
  assert.equal(skillRes.status, 200);
  assert.ok((await skillRes.text()).includes("usage-limits"));

  const rootRes = await siteWorker.fetch(new Request("https://gauge.example.com/"), siteEnv);
  assert.equal(rootRes.status, 200);
  const rootHtml = await rootRes.text();
  assert.ok(rootHtml.includes("Agent Gauge"));
  assert.ok(rootHtml.includes("https://gauge.example.com/install.sh"));
  assert.ok(rootHtml.includes("https://gauge.example.com/install.ps1"));
});

test("skill coverage is synced per machine, cleaned, and visible only to the owner", async () => {
  const { env } = await createTestEnv("owner-passphrase-123456");
  const login = await callWorker(env, "/api/auth/login", { method: "POST", body: { passphrase: "owner-passphrase-123456" } });
  const headers = { Cookie: login.headers.get("set-cookie").split(";")[0] };
  const mint = async (scope) => (await callWorker(env, "/api/tokens", { method: "POST", headers, body: { name: scope, scope } })).json.token;
  const syncAuth = { Authorization: `Bearer ${await mint("sync")}` };
  const push = (body) => callWorker(env, "/api/sync", { method: "POST", headers: syncAuth, body: { limits: [], ...body } });
  assert.equal((await push({ machineId: "old" })).status, 200);
  assert.equal((await push({
    machineId: "mac",
    skill: [
      { id: "a", provider: "claude", label: "Claude Work", status: "missing", removed: true, folder: "/Users/someone/.claude-work" },
      { id: "b", provider: "claude", label: "Bad", status: "<img>" },
    ],
  })).status, 200);
  await push({ machineId: "mac" });

  const { json } = await callWorker(env, "/api/skill", { headers });
  const byId = Object.fromEntries(json.machines.map((m) => [m.id, m.accounts]));
  assert.equal(byId.old, null);
  assert.deepEqual(byId.mac, [{ id: "a", provider: "claude", label: "Claude Work", status: "missing", removed: true }]);
  const readAuth = { Authorization: `Bearer ${await mint("limits:read")}` };
  assert.equal((await callWorker(env, "/api/skill", { headers: readAuth })).status, 403);
  assert.equal((await callWorker(env, "/api/skill")).status, 401);
});

test("multi-machine limits and usage deduplicate matching accounts with different instance IDs", async () => {
  const { env } = await createTestEnv("owner-passphrase-123456");
  const login = await callWorker(env, "/api/auth/login", { method: "POST", body: { passphrase: "owner-passphrase-123456" } });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const syncTok = (await callWorker(env, "/api/tokens", {
    method: "POST",
    headers: { Cookie: cookie },
    body: { name: "Sync", scope: "sync" },
  })).json.token;

  const older = "2027-01-01T20:00:00.000Z";
  const newer = "2027-01-01T22:00:00.000Z";
  const reset = new Date(Date.now() + 48 * 3600000).toISOString();

  // Save a renewal override under the Mac's instance ID before Windows pushes a fresher reading under a different ID.
  const saveRenewal = await callWorker(env, "/api/renewals", {
    method: "PUT",
    headers: { Cookie: cookie },
    body: { accountId: "t3:claudeAgent_2", date: "2027-02-15", cadence: "monthly" },
  });
  assert.equal(saveRenewal.status, 200);

  const agg = (costUsd, tokens) => ({
    totals: { uncachedInputTokens: tokens, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    totalTokens: tokens,
    costUsd,
    cacheSavingsUsd: 0,
    categoryCostUsd: { input: costUsd, cacheRead: 0, cacheWrite: 0, output: 0 },
    records: 1,
    sessions: 1,
    unpricedTokens: 0,
    costSource: "priced",
  });

  await callWorker(env, "/api/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${syncTok}` },
    body: {
      machineId: "mac",
      machineLabel: "Mac",
      limits: [
        sanitizeAccountLimit({
          id: "t3:claudeAgent_2",
          provider: "claude",
          label: "Claude MSD",
          checkedAt: older,
          windows: [{ id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 80, resetsAt: reset }],
        }),
        sanitizeAccountLimit({
          id: "t3:claudeAgent_claude_hamza",
          provider: "claude",
          label: "Claude Hamza",
          checkedAt: newer,
          windows: [{ id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 50, resetsAt: reset }],
        }),
        sanitizeAccountLimit({
          id: "t3:claudeAgent",
          provider: "claude",
          label: "Claude",
          checkedAt: older,
          windows: [{ id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 90, resetsAt: reset }],
        }),
      ],
      usage: {
        7: {
          summary: agg(10, 1000),
          providers: [{
            provider: "claude",
            multiAccount: true,
            ...agg(10, 1000),
            accounts: [{ id: "claudeAgent_2", label: "Claude MSD", provider: "claude", ...agg(10, 1000) }],
          }],
          models: [],
          trend: [{ bucket: "2027-01-01", provider: "claude", tokens: 1000, costUsd: 10 }],
          accountTrend: [{ bucket: "2027-01-01", provider: "claude", accountId: "claudeAgent_2", tokens: 1000, costUsd: 10 }],
          modelTrend: [],
          sources: [],
          meta: { sinceMs: Date.now() - 7 * 86400000, untilMs: Date.now(), timeZone: "UTC", recordsScanned: 1 },
        },
      },
    },
  });

  await callWorker(env, "/api/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${syncTok}` },
    body: {
      machineId: "win",
      machineLabel: "Windows",
      limits: [
        sanitizeAccountLimit({
          id: "t3:claude_msd",
          provider: "claude",
          label: "Claude MSD",
          checkedAt: newer,
          windows: [{ id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 87, resetsAt: reset }],
        }),
        sanitizeAccountLimit({
          id: "t3:claude_hamza",
          provider: "claude",
          label: "Claude Hamza",
          checkedAt: older,
          windows: [{ id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 45, resetsAt: reset }],
        }),
        sanitizeAccountLimit({
          id: "standalone:claude",
          provider: "claude",
          label: "Claude Code",
          checkedAt: newer,
          windows: [{ id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 95, resetsAt: reset }],
        }),
      ],
      usage: {
        7: {
          summary: agg(5, 500),
          providers: [{
            provider: "claude",
            multiAccount: true,
            ...agg(5, 500),
            accounts: [{ id: "claude_msd", label: "Claude MSD", provider: "claude", ...agg(5, 500) }],
          }],
          models: [],
          trend: [{ bucket: "2027-01-01", provider: "claude", tokens: 500, costUsd: 5 }],
          accountTrend: [{ bucket: "2027-01-01", provider: "claude", accountId: "claude_msd", tokens: 500, costUsd: 5 }],
          modelTrend: [],
          sources: [],
          meta: { sinceMs: Date.now() - 7 * 86400000, untilMs: Date.now(), timeZone: "UTC", recordsScanned: 1 },
        },
      },
    },
  });

  const limRes = await callWorker(env, "/api/limits", { headers: { Cookie: cookie } });
  assert.equal(limRes.status, 200);
  const limits = limRes.json.limits;
  assert.equal(limits.length, 3);

  const msd = limits.find((a) => a.label === "Claude MSD");
  assert.equal(msd.id, "t3:claudeAgent_2"); // Keeps the alias ID that owns the renewal override
  assert.equal(msd.windows[0].usedPercent, 87); // Uses fresher Windows reading
  assert.equal(msd.renewal?.anchorDate, "2027-02-15"); // Preserves renewal override across alias IDs

  const hamza = limits.find((a) => a.label === "Claude Hamza");
  assert.equal(hamza.windows[0].usedPercent, 50); // Uses fresher Mac reading

  const mainClaude = limits.find((a) => a.id === "t3:claudeAgent");
  assert.ok(mainClaude); // Prefers t3: canonical ID over standalone:
  assert.equal(mainClaude.windows[0].usedPercent, 95); // Uses fresher standalone reading

  // Usage accounts and accountTrend also merge across different machine instance IDs
  const dashRes = await callWorker(env, "/api/dashboard?days=7", { headers: { Cookie: cookie } });
  assert.equal(dashRes.status, 200);
  const claudeAccounts = dashRes.json.providers.find((p) => p.provider === "claude").accounts;
  assert.equal(claudeAccounts.length, 1);
  assert.equal(claudeAccounts[0].label, "Claude MSD");
  assert.equal(claudeAccounts[0].costUsd, 15);
  assert.equal(dashRes.json.accountTrend.length, 1);
  assert.equal(dashRes.json.accountTrend[0].costUsd, 15);
});
