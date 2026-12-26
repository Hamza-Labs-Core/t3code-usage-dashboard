import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-gauge-skill-")));
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  T3CODE_HOME: path.join(home, ".t3"),
  // Setup may be run from inside one account; the others must still be found.
  CLAUDE_CONFIG_DIR: path.join(home, ".claude-b"),
  CODEX_HOME: path.join(home, ".codex"),
  KIMI_CODE_HOME: path.join(home, ".kimi-code"),
  GEMINI_HOME: path.join(home, ".gemini"),
  OPENCODE_DATA_DIR: path.join(home, "opencode"),
});
const { SKILL_SOURCE, installSkillEverywhere, installSkillInto, skillCoverage, skillStatus } = await import("../src/skill.js");
after(() => fs.rmSync(home, { recursive: true, force: true }));

for (const dir of [
  ".claude", ".claude-b", ".claude_old/projects", ".claude-notes", ".codex", ".codex-work",
  ".kimi-code", ".gemini/config", ".gemini/antigravity", "opencode",
]) fs.mkdirSync(path.join(home, dir), { recursive: true });

const settings = {
  providerInstances: {
    a: { driver: "claudeAgent", displayName: "Claude B", config: { homePath: "~/.claude-b" } },
    b: { driver: "codex", displayName: "Codex Work", config: { homePath: "~/.codex-work" } },
    off: { driver: "cursor", enabled: false },
    other: { driver: "newagent", displayName: "New Agent" },
    glm: { driver: "acpRegistry", displayName: "GLM", config: { agentId: "glm-acp-agent" } },
  },
};

test("every provider and every account is covered once, then installed", () => {
  const before = skillCoverage({ settings, includePaths: true });
  assert.deepEqual(before.map((a) => [a.label, a.folder]), [
    ["Claude B", "~/.claude-b/skills"],
    ["Claude", "~/.claude/skills"],
    ["claude_old", "~/.claude_old/skills"],
    ["Codex Work", "~/.codex-work/skills"],
    ["Codex", "~/.codex/skills"],
    ["OpenCode", "~/.agents/skills"],
    ["Antigravity", "~/.gemini/config/skills"],
    ["Kimi Code", "~/.agents/skills"],
    ["GLM", "~/.claude/skills"],
    ["New Agent", "~/.agents/skills"],
  ].map(([label, folder]) => [label, folder.replaceAll("/", path.sep)]));
  assert.ok(before.every((a) => a.status === "missing"));

  assert.ok(installSkillEverywhere(settings).every((r) => r.changed));
  assert.ok(skillCoverage({ settings }).every((a) => a.status === "installed"));
  assert.ok(installSkillEverywhere(settings).every((r) => !r.changed), "a rerun changes nothing");
  assert.ok(!JSON.stringify(skillCoverage({ settings })).includes(home), "paths are left out by default");
});

test("someone else's skill is left alone, and a broken link is repaired", () => {
  const custom = path.join(home, "custom");
  fs.mkdirSync(path.join(custom, "usage-limits"), { recursive: true });
  fs.writeFileSync(path.join(custom, "usage-limits", "SKILL.md"), "mine");
  assert.equal(installSkillInto(custom).status, "different");
  assert.equal(fs.readFileSync(path.join(custom, "usage-limits", "SKILL.md"), "utf8"), "mine");

  const moved = path.join(home, "moved");
  fs.mkdirSync(moved);
  fs.symlinkSync(path.join(home, "gone"), path.join(moved, "usage-limits"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(skillStatus(moved), "missing");
  assert.equal(installSkillInto(moved).changed, true);
  assert.equal(fs.realpathSync(path.join(moved, "usage-limits")), fs.realpathSync(SKILL_SOURCE));
});
