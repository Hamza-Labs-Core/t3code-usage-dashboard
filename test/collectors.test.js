import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
const { collectAllUsage, findT3ScanCache, readT3AntigravityUsage } = await import("../src/collectors.js");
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
