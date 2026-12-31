import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

import worker, { hashPassphrase } from "../cloudflare/src/worker.js";
import { applyConnectedTokens, buildConnectUrl, startCallbackServer } from "../src/connect.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(repoRoot, "public");
const migrationsDir = path.join(repoRoot, "cloudflare/migrations");
const migrationSql = fs
  .readdirSync(migrationsDir)
  .sort()
  .map((f) => fs.readFileSync(path.join(migrationsDir, f), "utf8"))
  .join("\n");

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

const PASSPHRASE = "safari-webkit-firefox-chromium-passphrase";

function makeD1Adapter() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(migrationSql);

  const wrap = (sql, params = []) => ({
    bind(...nextParams) {
      return wrap(sql, nextParams);
    },
    async first() {
      return db.prepare(sql).get(...params) ?? null;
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

async function startWorkerServer() {
  const { db, D1 } = makeD1Adapter();
  const hash = await hashPassphrase(PASSPHRASE);
  const env = {
    DB: D1,
    OWNER_PASSPHRASE_HASH: hash,
    ASSETS: {
      async fetch(req) {
        const url = new URL(req.url);
        const rel = url.pathname === "/" ? "/index.html" : url.pathname;
        const file = path.resolve(publicDir, `.${rel}`);
        if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file)) {
          return new Response("Not found", { status: 404 });
        }
        return new Response(fs.readFileSync(file), {
          status: 200,
          headers: { "Content-Type": CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream" },
        });
      },
    },
  };

  // Seed one synced machine with usage, limits, and skill coverage.
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);
  const untilMs = Date.now();
  const sinceMs = untilMs - 7 * 86400000;
  const usageSnap = {
    summary: {
      totals: {
        uncachedInputTokens: 150000,
        cachedInputTokens: 800000,
        cacheCreationTokens: 25000,
        outputTokens: 60000,
        reasoningTokens: 20000,
      },
      totalTokens: 1035000,
      costUsd: 12.45,
      cacheSavingsUsd: 4.1,
      categoryCostUsd: { input: 3.1, cacheRead: 1.5, cacheWrite: 0.45, output: 7.4 },
      sessions: 9,
      records: 42,
      unpricedRecords: 0,
      unpricedTokens: 0,
    },
    providers: [
      {
        provider: "claude",
        totals: { uncachedInputTokens: 100000, cachedInputTokens: 500000, cacheCreationTokens: 25000, outputTokens: 40000, reasoningTokens: 0 },
        totalTokens: 665000,
        costUsd: 9.2,
        cacheSavingsUsd: 2.5,
        categoryCostUsd: { input: 2.0, cacheRead: 1.0, cacheWrite: 0.45, output: 5.75 },
        sessions: 6,
        records: 28,
        unpricedRecords: 0,
        unpricedTokens: 0,
        costSource: "modelPriced",
        multiAccount: true,
        accounts: [
          {
            id: "claudeAgent",
            label: "Claude Main",
            provider: "claude",
            totals: { uncachedInputTokens: 60000, cachedInputTokens: 300000, cacheCreationTokens: 15000, outputTokens: 25000, reasoningTokens: 0 },
            totalTokens: 400000,
            costUsd: 5.5,
            sessions: 4,
            records: 18,
            costSource: "modelPriced",
          },
          {
            id: "claude_work",
            label: "Claude Work",
            provider: "claude",
            totals: { uncachedInputTokens: 40000, cachedInputTokens: 200000, cacheCreationTokens: 10000, outputTokens: 15000, reasoningTokens: 0 },
            totalTokens: 265000,
            costUsd: 3.7,
            sessions: 2,
            records: 10,
            costSource: "modelPriced",
          },
        ],
      },
      {
        provider: "opencode",
        totals: { uncachedInputTokens: 50000, cachedInputTokens: 300000, cacheCreationTokens: 0, outputTokens: 20000, reasoningTokens: 20000 },
        totalTokens: 370000,
        costUsd: 3.25,
        cacheSavingsUsd: 1.6,
        categoryCostUsd: { input: 1.1, cacheRead: 0.5, cacheWrite: 0, output: 1.65 },
        sessions: 3,
        records: 14,
        unpricedRecords: 0,
        unpricedTokens: 0,
        costSource: "modelPriced",
        multiAccount: true,
        accounts: [
          {
            id: "claudeAgent",
            label: "Claude Main",
            provider: "claude",
            totals: { uncachedInputTokens: 60000, cachedInputTokens: 300000, cacheCreationTokens: 15000, outputTokens: 25000, reasoningTokens: 0 },
            totalTokens: 400000,
            costUsd: 5.5,
            sessions: 4,
            records: 18,
            costSource: "modelPriced",
          },
          {
            id: "claude_work",
            label: "Claude Work",
            provider: "claude",
            totals: { uncachedInputTokens: 40000, cachedInputTokens: 200000, cacheCreationTokens: 10000, outputTokens: 15000, reasoningTokens: 0 },
            totalTokens: 265000,
            costUsd: 3.7,
            sessions: 2,
            records: 10,
            costSource: "modelPriced",
          },
        ],
      },
    ],
    models: [
      {
        provider: "claude",
        model: "claude-sonnet-4-6",
        totals: { uncachedInputTokens: 100000, cachedInputTokens: 500000, cacheCreationTokens: 25000, outputTokens: 40000, reasoningTokens: 0 },
        totalTokens: 665000,
        costUsd: 9.2,
        records: 28,
        sessions: 6,
        costSource: "modelPriced",
      },
      {
        provider: "opencode",
        model: "glm-5.4",
        totals: { uncachedInputTokens: 50000, cachedInputTokens: 300000, cacheCreationTokens: 0, outputTokens: 20000, reasoningTokens: 20000 },
        totalTokens: 370000,
        costUsd: 3.25,
        records: 14,
        sessions: 3,
        costSource: "modelPriced",
      },
    ],
    trend: [
      { bucket: today, provider: "claude", tokens: 665000, costUsd: 9.2 },
      { bucket: today, provider: "opencode", tokens: 370000, costUsd: 3.25 },
    ],
    accountTrend: [
      { bucket: today, provider: "claude", accountId: "claudeAgent", tokens: 400000, costUsd: 5.5 },
      { bucket: today, provider: "claude", accountId: "claude_work", tokens: 265000, costUsd: 3.7 },
    ],
    modelTrend: [
      { bucket: today, provider: "claude", model: "claude-sonnet-4-6", tokens: 665000, costUsd: 9.2 },
      { bucket: today, provider: "opencode", model: "glm-5.4", tokens: 370000, costUsd: 3.25 },
    ],
    sources: [{ id: "opencode-db", label: "OpenCode", status: "ok", records: 14 }],
    meta: { readAt: nowIso, sinceMs, untilMs, timeZone: "UTC", pricingFetchedAt: nowIso, liveLimits: true, recordsScanned: 42 },
  };
  const limitsSnap = [
    {
      id: "t3:claudeAgent",
      provider: "claude",
      label: "Claude",
      checkedAt: nowIso,
      windows: [
        { id: "five_hour", label: "5-hour", kind: "session", usedPercent: 25, resetsAt: new Date(untilMs + 3600_000).toISOString(), windowDurationMins: 300 },
        { id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 40, resetsAt: new Date(untilMs + 3 * 86400_000).toISOString(), windowDurationMins: 10080 },
      ],
      unavailable: null,
      source: "T3 provider cache",
    },
    {
      id: "t3:opencode",
      provider: "opencode",
      label: "OpenCode",
      checkedAt: nowIso,
      windows: [
        { id: "go_rolling", label: "Go session", kind: "session", usedPercent: 100, resetsAt: new Date(untilMs + 3600_000).toISOString(), windowDurationMins: 300 },
        { id: "go_weekly", label: "Go weekly", kind: "weekly", usedPercent: 43, resetsAt: new Date(untilMs + 6 * 86400_000).toISOString(), windowDurationMins: 10080 },
      ],
      unavailable: null,
      source: "OpenCode live API",
    },
  ];
  const skillSnap = [
    { id: "claudeAgent", provider: "claude", label: "Claude", status: "installed" },
    { id: "opencode", provider: "opencode", label: "OpenCode", status: "missing", removed: true },
  ];

  db.prepare(
    "INSERT INTO machines (id, label, platform, last_sync_at, last_limits_at, last_usage_at, skill_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("test-mac", "Test Mac", "darwin-arm64", nowIso, nowIso, nowIso, JSON.stringify(skillSnap));
  db.prepare("INSERT INTO snapshots (machine_id, kind, payload_json, updated_at) VALUES (?, 'limits', ?, ?)").run(
    "test-mac",
    JSON.stringify(limitsSnap),
    nowIso,
  );
  for (const d of [1, 7, 30, 90]) {
    db.prepare("INSERT INTO snapshots (machine_id, kind, payload_json, updated_at) VALUES (?, ?, ?, ?)").run(
      "test-mac",
      `usage:${d}`,
      JSON.stringify(usageSnap),
      nowIso,
    );
  }

  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) headers.set(k, v.join(", "));
        else if (v !== undefined) headers.set(k, v);
      }
      const wReq = new Request(`http://${req.headers.host}${req.url}`, {
        method: req.method,
        headers,
        ...(body && !["GET", "HEAD"].includes(req.method) ? { body } : {}),
      });
      const wRes = await worker.fetch(wReq, env);
      const outHeaders = {};
      wRes.headers.forEach((v, k) => {
        if (k === "set-cookie") {
          outHeaders[k] = outHeaders[k] ? [...(Array.isArray(outHeaders[k]) ? outHeaders[k] : [outHeaders[k]]), v] : v;
        } else {
          outHeaders[k] = v;
        }
      });
      res.writeHead(wRes.status, outHeaders);
      res.end(Buffer.from(await wRes.arrayBuffer()));
    } catch (err) {
      console.error(err);
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Internal test server error");
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const ALL_BROWSERS = { chromium, firefox, webkit };
const requested = (process.env.PLAYWRIGHT_BROWSER || "all").toLowerCase();
const browserEntries =
  requested === "all"
    ? Object.entries(ALL_BROWSERS)
    : [[requested, ALL_BROWSERS[requested]]];

for (const [name, launcher] of browserEntries) {
  if (!launcher) throw new Error(`Unknown PLAYWRIGHT_BROWSER="${name}" (expected chromium, firefox, webkit, or all)`);
}

let server;
before(async () => {
  server = await startWorkerServer();
});
after(async () => {
  await server?.close();
});

for (const [browserName, launcher] of browserEntries) {
  test(`[${browserName}] login form is AutoFill-safe and full dashboard flow works`, async () => {
    const browser = await launcher.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const pageErrors = [];
      const consoleErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });

      await page.goto(server.url, { waitUntil: "networkidle" });

      // 1. Verify login form structure matches Safari/WebKit AutoFill best practices.
      await page.waitForSelector("#auth-login-form");
      const formMeta = await page.evaluate(() => {
        const form = document.querySelector("#auth-login-form");
        const user = document.querySelector("#auth-username");
        const pass = document.querySelector("#auth-passphrase");
        const label = document.querySelector('label[for="auth-passphrase"]');
        window.__loginFormNode = form;
        window.__passInputNode = pass;
        return {
          method: form?.getAttribute("method"),
          action: form?.getAttribute("action"),
          userAuto: user?.getAttribute("autocomplete"),
          userName: user?.getAttribute("name"),
          passType: pass?.getAttribute("type"),
          passAuto: pass?.getAttribute("autocomplete"),
          passAutofocus: pass?.hasAttribute("autofocus"),
          hasLabel: Boolean(label),
        };
      });
      assert.deepEqual(formMeta, {
        method: "post",
        action: "/api/auth/login",
        userAuto: "username",
        userName: "username",
        passType: "password",
        passAuto: "current-password",
        passAutofocus: false,
        hasLabel: true,
      });

      // 2. Wrong passphrase must NOT replace/detach the <form> or <input> DOM nodes.
      await page.fill("#auth-passphrase", "wrong-passphrase-123");
      await page.click("[data-auth-submit]");
      await page.waitForSelector('[data-auth-error]:not([hidden])');
      const errorText = await page.textContent("[data-auth-error]");
      assert.match(errorText, /Invalid passphrase/i);
      const nodesPreserved = await page.evaluate(() => ({
        sameForm: document.querySelector("#auth-login-form") === window.__loginFormNode,
        sameInput: document.querySelector("#auth-passphrase") === window.__passInputNode,
      }));
      assert.deepEqual(nodesPreserved, { sameForm: true, sameInput: true });

      // Clear expected 401 console error from the wrong-passphrase test before verifying normal flows.
      consoleErrors.length = 0;

      // 3. Valid passphrase signs in and loads the dashboard.
      await page.fill("#auth-passphrase", PASSPHRASE);
      await page.click("[data-auth-submit]");
      await page.waitForSelector("#usageView:not([hidden]) .headline-value");
      assert.match(await page.textContent("#usageView .headline-value"), /12\.45/);
      assert.ok((await page.locator("#chart svg").count()) === 1, "usage chart SVG rendered");
      assert.match(await page.textContent("#usageView .overview-left"), /Claude Work/);

      // 3b. Switch to Models view: shows per-model cost/tokens and hides individual account info.
      await page.click('[data-group-by="model"]');
      await page.waitForSelector('[data-group-by="model"][aria-pressed="true"]');
      const modelOverview = await page.textContent("#usageView .overview-left");
      assert.match(modelOverview, /claude-sonnet-4-6/);
      assert.match(modelOverview, /glm-5\.4/);
      assert.doesNotMatch(modelOverview, /Claude Main|Claude Work/);
      assert.ok((await page.locator("#chart svg").count()) === 1, "model chart SVG rendered");
      await page.click('[data-breakdown="time"]');
      const modelTimeHeader = await page.textContent("#usageView thead");
      assert.match(modelTimeHeader, /claude-sonnet-4-6/);
      assert.doesNotMatch(modelTimeHeader, /Claude Main|Claude Work/);
      // Switch back to Providers view and confirm accounts reappear.
      await page.click('[data-group-by="provider"]');
      await page.waitForSelector('[data-group-by="provider"][aria-pressed="true"]');
      assert.match(await page.textContent("#usageView .overview-left"), /Claude Work/);

      // 4. Reload preserves session cookie (no login screen flash/redirect).
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector("#usageView:not([hidden]) .headline-value");

      // 5. Switch to Tokens and Limits views.
      await page.click('[data-metric="tokens"]');
      await page.waitForSelector("#usageView:not([hidden]) .headline-value");
      await page.click('[data-metric="limits"]');
      await page.waitForSelector("#limitsView:not([hidden]) .account");
      const limitsText = await page.textContent("#limitsView");
      assert.match(limitsText, /OpenCode/);
      assert.match(limitsText, /Go session/);

      // 6. Open Skill page and verify removed-manually note renders cleanly.
      await page.click("#skillBtn");
      await page.waitForSelector("#skillView:not([hidden]) table");
      const skillText = await page.textContent("#skillView");
      assert.match(skillText, /Test Mac/);
      assert.match(skillText, /Removed manually/);

      // 7. Open Access panel, create and revoke a token, then sign out.
      await page.click("#accessBtn");
      await page.locator("#accessView").getByText("Test Mac").waitFor();
      await page.fill('[data-create-token-form] input[name="name"]', `${browserName} agent`);
      await page.selectOption('[data-create-token-form] select[name="scope"]', "limits:read");
      await page.click('[data-create-token-form] button[type="submit"]');
      await page.waitForSelector(".token-reveal code");
      assert.match(await page.textContent(".token-reveal code"), /^ud_lim_/);
      await page.click("[data-revoke-token]");
      await page.waitForSelector("text=Revoked");

      // 8. Sign out returns cleanly to the login form.
      await page.click("[data-logout]");
      await page.waitForSelector("#auth-login-form");

      // 9. One-click browser device pairing (`gauge connect`) flow while signed out -> login -> approve -> callback -> redirect.
      const pairState = "browser_pair_state_nonce_123456";
      const cb = await startCallbackServer({ dashboardUrl: server.url, expectedState: pairState, timeoutMs: 15000 });
      try {
        const connectUrl = buildConnectUrl(server.url, {
          port: cb.port,
          state: pairState,
          machine: "Windows PC",
          platform: "win32-x64",
        });
        await page.goto(connectUrl, { waitUntil: "networkidle" });
        await page.waitForSelector("#auth-login-form");
        assert.match(await page.textContent("#authView"), /Windows PC/);

        await page.fill("#auth-passphrase", PASSPHRASE);
        await page.click("[data-auth-submit]");
        await page.waitForSelector("#connectView:not([hidden]) [data-connect-approve]");
        assert.match(await page.textContent("#connectView"), /Connect Windows PC/);

        const tokensPromise = cb.waitForTokens();
        await page.click("[data-connect-approve]");
        const { syncToken, agentToken } = await tokensPromise;
        assert.match(syncToken, /^ud_sync_/);
        assert.match(agentToken, /^ud_lim_/);

        // Browser should land back on the dashboard with the connected notice and no tokens in the URL.
        await page.waitForSelector("[data-dismiss-connected]");
        assert.ok(!page.url().includes("ud_sync_"), "sync token must not stay in URL");
        assert.ok(!page.url().includes("ud_lim_"), "agent token must not stay in URL");

        // Verify the received tokens actually configure both CLIs cleanly.
        const tmpCfg = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".connect-cfg-"));
        try {
          const applied = await applyConnectedTokens({
            url: server.url,
            syncToken,
            agentToken,
            machineLabel: "Windows PC",
            allowInsecureLocal: true,
            configDir: tmpCfg,
            skipSkill: true,
            skipPush: true,
            skipService: true,
            log: () => {},
          });
          assert.equal(applied.machineLabel, "Windows PC");
        } finally {
          fs.rmSync(tmpCfg, { recursive: true, force: true });
        }
      } finally {
        await cb.close();
      }

      // 10. Mobile viewport check (no horizontal overflow on dashboard).
      await page.setViewportSize({ width: 390, height: 844 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(overflow, false, "no horizontal overflow at 390px mobile width");

      assert.deepEqual(pageErrors, [], `unexpected page errors in ${browserName}: ${pageErrors.join("; ")}`);
      assert.deepEqual(consoleErrors, [], `unexpected console errors in ${browserName}: ${consoleErrors.join("; ")}`);
      await context.close();
    } finally {
      await browser.close();
    }
  });
}
