import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";

// config.js reads these once at import, so point every source at an empty home first.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-gauge-collectors-")));
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  T3CODE_HOME: path.join(home, ".t3"),
  CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
  CODEX_HOME: path.join(home, ".codex"),
  KIMI_CODE_HOME: path.join(home, ".kimi-code"),
  OPENCODE_DATA_DIR: path.join(home, "opencode"),
});
const { collectAllUsage, findT3ScanCache, readStandaloneOpenCodeUsage, readT3AntigravityUsage } = await import("../src/collectors.js");
const { parseOpenCodeConsoleLimits, parseOpenCodeGoLimits } = await import("../src/limits.js");
const { aggregateRecords } = await import("../src/usage.js");
after(() => fs.rmSync(home, { recursive: true, force: true }));

const userdata = path.join(home, ".t3", "userdata");
fs.mkdirSync(userdata, { recursive: true });
const now = Date.now();
const since = now - 7 * 86400000;
const write = (file, body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
};
const row = (key, output = 10) => [now - 3600000, 0, 0, 1, 2, 3, output, 0, key, null, 0];
const transcript = (account, name) => path.join(home, account, "projects", "p", `${name}.jsonl`);
const line = (id, at = now - 1000) =>
  `${JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), requestId: `r-${id}`, sessionId: "s", message: { id, model: "claude-x", usage: { input_tokens: 1, output_tokens: 5 } } })}\n`;
const settings = {
  providerInstances: {
    claudeAgent: { driver: "claudeAgent", displayName: "Main" },
    second: { driver: "claudeAgent", displayName: "Second", config: { homePath: path.join(home, ".claude-second") } },
  },
};
const cacheFile = (r, extra = {}) => ({ s: 1, m: now - 3600000, p: "claude", r, t: [], ...extra });
const keysFor = (result, account) => result.records.filter((r) => r.accountId === account).map((r) => r.dedupeKey).sort();

test("without a T3 cache, every configured Claude account is read", async () => {
  write(transcript(".claude", "a"), line("a"));
  write(transcript(".claude-second", "b"), line("b"));
  const result = await collectAllUsage(settings, since, true);
  assert.deepEqual(keysFor(result, "claudeAgent"), ["a:r-a"]);
  assert.deepEqual(keysFor(result, "second"), ["b:r-b"]);
});

test("the newest T3 cache version is used, with its changes file and shared fork records", async () => {
  const base = path.join(userdata, "usage-scan-cache-v99.json");
  const gone = (name) => transcript(".claude-second", name);
  write(path.join(userdata, "usage-scan-cache-v17.json"), { version: 17, models: [], sessions: [], files: {} });
  write(base, {
    version: 99,
    baseId: "one",
    models: ["claude-x"],
    sessions: ["s1", "fork"],
    sources: {},
    files: {
      [gone("orig")]: cacheFile([row("k1"), row("k2"), row("k3")]),
      [gone("fork")]: cacheFile([[gone("orig"), 1, 2], row("k4")], { session: 1 }),
      [gone("edited")]: cacheFile([row("old")]),
    },
  });
  write(`${base}.changes`, { version: 99, baseId: "one", models: ["claude-x"], sessions: ["s1"], files: { [gone("edited")]: cacheFile([row("new")]) } });
  assert.equal(findT3ScanCache(), base);
  const result = await collectAllUsage(settings, since, true);
  assert.equal(result.sources.find((s) => s.id === "t3-cache").status, "ok");
  assert.deepEqual(keysFor(result, "second"), ["b:r-b", "k1", "k2", "k2", "k3", "k3", "k4", "new"]);
  assert.deepEqual(result.records.filter((r) => r.sessionId === "fork").map((r) => r.dedupeKey), ["k2", "k3"]);

  // A changes file left over from another snapshot must be ignored.
  write(`${base}.changes`, { version: 99, baseId: "other", models: ["claude-x"], sessions: ["s1"], files: { [gone("edited")]: cacheFile([row("wrong")]) } });
  assert.ok(keysFor(await collectAllUsage(settings, since, true), "second").includes("old"));
});

test("an unreadable T3 cache is reported and the accounts are still read", async () => {
  write(path.join(userdata, "usage-scan-cache-v100.json"), "{ not json");
  const result = await collectAllUsage(settings, since, true);
  assert.equal(result.sources.find((s) => s.id === "t3-cache").status, "failed");
  assert.deepEqual(keysFor(result, "second"), ["b:r-b"]);
  fs.rmSync(path.join(userdata, "usage-scan-cache-v100.json"));
});

test("a Claude folder with no configured account never exposes its path", async () => {
  write(transcript(".claude-old", "c"), line("c"));
  write(path.join(userdata, "usage-scan-cache-v101.json"), {
    version: 101, models: [], sessions: [], files: {},
    sources: { "claude\0old": { dir: path.join(home, ".claude-old", "projects") } },
  });
  const record = (await collectAllUsage(settings, since, true)).records.find((r) => r.dedupeKey === "c:r-c");
  assert.equal(record.accountLabel, "claude-old");
  assert.ok(!record.accountId.includes(home));
});

test("Antigravity copies that share an id count once", () => {
  const file = path.join(userdata, "usage-antigravity-cache-v1.json");
  const candidate = (keys, output) => [now - 5000, 0, 1, 10, 20, 0, output, 0, keys[0], 7, 0, 2, keys];
  write(file, {
    version: 3,
    strings: ["gemini-4-neon-high", "chat"],
    databases: {
      one: { f: "x", m: [[7, 0]], c: [candidate(["a"], 5), candidate(["b"], 6), candidate(["a", "b"], 9)] },
      two: { f: "y", m: [], c: [candidate(["b", "c"], 4), candidate(["d"], 1)] },
      empty: { f: "z", n: true },
    },
  });
  const { records, source } = readT3AntigravityUsage(file);
  assert.equal(source.status, "ok");
  assert.deepEqual(records.map((r) => r.totals.outputTokens).sort(), [1, 9]);
  assert.equal(records[0].rateModel, "gemini/gemini-4-neon");
});

test("OpenCode usage counts reasoning in output, deduplicates forks, and marks gateway free models as $0", () => {
  const ocDir = path.join(home, "opencode");
  fs.mkdirSync(ocDir, { recursive: true });
  const dbPath = path.join(ocDir, "opencode.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      fork_session_id TEXT,
      fork_boundary TEXT,
      time_created INTEGER NOT NULL
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `);
  const t1 = now - 60_000;
  const t2 = now - 30_000;
  const tFork = now - 20_000;
  const t3 = now - 10_000;
  db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?)").run("ses_parent", null, null, t1 - 1000);
  db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?)").run(
    "ses_fork",
    "ses_parent",
    JSON.stringify({ type: "through", messageID: "msg_1" }),
    tFork,
  );
  const insertMsg = db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)");
  // Paid Go model with reasoning tokens and cost: 0 (subscription) -> output = 200 + 500, reportedCostUsd = null
  insertMsg.run("msg_1", "ses_parent", "assistant", 1, t1, JSON.stringify({
    time: { created: t1 },
    model: { id: "glm-5.4", providerID: "opencode-go" },
    cost: 0,
    tokens: { input: 1000, output: 200, reasoning: 500, cache: { read: 3000, write: 0 } },
  }));
  // Forked copy of msg_1 under a new ID must NOT be double-counted.
  insertMsg.run("msg_1_copy", "ses_fork", "assistant", 1, t1, JSON.stringify({
    time: { created: t1 },
    model: { id: "glm-5.4", providerID: "opencode-go" },
    cost: 0,
    tokens: { input: 1000, output: 200, reasoning: 500, cache: { read: 3000, write: 0 } },
  }));
  // Free gateway model -> reportedCostUsd = 0, no opencode_go rateModel prefix.
  insertMsg.run("msg_2", "ses_fork", "compaction", 2, t3, JSON.stringify({
    time: { created: t3 },
    model: { id: "deepseek-v4.1-flash-free", providerID: "opencode" },
    cost: 0,
    tokens: { input: 400, output: 50, reasoning: 25, cache: { read: 0, write: 0 } },
  }));
  // Non-assistant/compaction row with tokens must be ignored.
  insertMsg.run("msg_user", "ses_parent", "user", 2, t2, JSON.stringify({
    time: { created: t2 },
    model: { id: "glm-5.4", providerID: "opencode-go" },
    tokens: { input: 9999, output: 9999, reasoning: 0, cache: { read: 0, write: 0 } },
  }));
  db.close();

  const { records, source } = readStandaloneOpenCodeUsage(since, { force: true });
  assert.equal(source.status, "ok");
  assert.equal(records.length, 2);

  const paid = records.find((r) => r.dedupeKey === "opencode:msg_1");
  assert.equal(paid.model, "glm-5.4");
  assert.equal(paid.rateModel, "opencode_go/glm-5.4");
  assert.equal(paid.totals.outputTokens, 700);
  assert.equal(paid.totals.reasoningTokens, 500);
  assert.equal(paid.reportedCostUsd, null);

  const free = records.find((r) => r.dedupeKey === "opencode:msg_2");
  assert.equal(free.model, "deepseek-v4.1-flash-free");
  assert.equal(free.rateModel, undefined);
  assert.equal(free.totals.outputTokens, 75);
  assert.equal(free.reportedCostUsd, 0);
});

test("OpenCode live limit parsers map Console and Go API payloads accurately", () => {
  const checkedAt = "2026-12-28T14:00:00.000Z";
  const consoleLimits = parseOpenCodeConsoleLimits({
    data: {
      workspace: { id: "wrk_1", name: "Default", usageURL: "https://opencode.ai/console/wrk_1/activity/overview" },
      go: {
        rolling: { percent: 98, limited: true, resetsAt: 1798471459000 },
        weekly: { percent: 43, limited: false, resetsAt: 1799020800000 },
        monthly: { percent: 24, limited: false, resetsAt: 1800983218000 },
      },
      budgets: [
        { id: "b1", limit: 50, spent: 12.5, scope: "combined", per: "set", coverage: "all", models: [], shared: true, resetsAt: 1800983218000 },
      ],
    },
  }, checkedAt);
  assert.equal(consoleLimits.source, "OpenCode live API");
  assert.equal(consoleLimits.externalUsage.url, "https://opencode.ai/console/wrk_1/activity/overview");
  assert.deepEqual(
    consoleLimits.windows.map((w) => [w.id, w.usedPercent, w.kind]),
    [
      ["go_rolling", 100, "session"],
      ["go_weekly", 43, "weekly"],
      ["go_monthly", 24, "monthly"],
      ["budget_b1", 25, "other"],
    ],
  );

  const goLimits = parseOpenCodeGoLimits({
    usage: {
      rolling: { percent: 60, resetsAt: "2026-12-28T16:00:00.000Z" },
      weekly: { percent: 30, resetsAt: "2027-01-04T00:00:00.000Z" },
      monthly: { percent: 15, resetsAt: "2027-01-26T17:00:00.000Z" },
    },
  }, checkedAt);
  assert.equal(goLimits.source, "OpenCode Go API");
  assert.deepEqual(goLimits.windows.map((w) => [w.id, w.usedPercent]), [["go_rolling", 60], ["go_weekly", 30], ["go_monthly", 15]]);
});

test("aggregateRecords produces per-model trend buckets matching totals", () => {
  const t = now - 3600_000;
  const agg = aggregateRecords(
    [
      {
        provider: "claude",
        accountId: "claudeAgent",
        accountLabel: "Main",
        timestampMs: t,
        model: "claude-opus-5-6",
        sessionId: "s1",
        totals: { uncachedInputTokens: 1000, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 500, reasoningTokens: 0 },
        reportedCostUsd: 0.25,
        speed: "standard",
        dedupeKey: "k1",
      },
      {
        provider: "claude",
        accountId: "second",
        accountLabel: "Second",
        timestampMs: t,
        model: "claude-opus-5-6",
        sessionId: "s2",
        totals: { uncachedInputTokens: 2000, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 500, reasoningTokens: 0 },
        reportedCostUsd: 0.5,
        speed: "standard",
        dedupeKey: "k2",
      },
      {
        provider: "opencode",
        timestampMs: t,
        model: "glm-5.4",
        sessionId: "s3",
        totals: { uncachedInputTokens: 500, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 500, reasoningTokens: 0 },
        reportedCostUsd: 0.1,
        speed: "standard",
        dedupeKey: "k3",
      },
    ],
    {
      sinceMs: since,
      untilMs: now,
      timeZone: "UTC",
      rates: new Map(),
      overrides: new Map(),
      aliases: new Map(),
      modelFilter: null,
      multiAccountProviders: new Set(["claude"]),
    },
  );
  assert.equal(agg.modelTrend.length, 2);
  const opus = agg.modelTrend.find((pt) => pt.model === "claude-opus-5-6");
  assert.equal(opus.tokens, 4000);
  assert.equal(opus.costUsd, 0.75);
  const glm = agg.modelTrend.find((pt) => pt.model === "glm-5.4");
  assert.equal(glm.tokens, 1000);
  assert.equal(glm.costUsd, 0.1);
});
