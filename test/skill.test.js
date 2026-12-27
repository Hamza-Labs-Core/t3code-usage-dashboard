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
  AGENT_GAUGE_STATE_DIR: path.join(home, ".state"),
});
const {
  SKILL_NAME,
  SKILL_SOURCE,
  installSkillEverywhere,
  installSkillInto,
  skillCoverage,
  skillStatus,
  syncSkillTargets,
} = await import("../src/skill.js");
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

test("auto-sync stays idle before the skill has ever been installed", () => {
  assert.deepEqual(syncSkillTargets(settings), []);
  assert.ok(skillCoverage({ settings }).every((a) => a.status === "missing" && !a.removed));
});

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

test("auto-sync installs new accounts, remembers manual removals, and repairs broken links", () => {
  // Adding a brand new account after initial install gets picked up automatically.
  fs.mkdirSync(path.join(home, ".claude-new", "projects"), { recursive: true });
  const added = syncSkillTargets(settings);
  assert.ok(added.some((r) => r.changed && r.labels.includes("claude-new")));
  assert.equal(skillStatus(path.join(home, ".claude-new", "skills")), "installed");

  // Manually removing the skill from one account is remembered and never auto-reinstalled.
  const workSkill = path.join(home, ".codex-work", "skills", SKILL_NAME);
  fs.unlinkSync(workSkill);
  const firstCheck = syncSkillTargets(settings);
  assert.ok(firstCheck.some((r) => r.status === "skipped" && r.labels.includes("Codex Work")));
  assert.equal(skillStatus(path.join(home, ".codex-work", "skills")), "missing");

  const secondCheck = syncSkillTargets(settings);
  assert.ok(secondCheck.every((r) => !r.changed));
  assert.equal(skillStatus(path.join(home, ".codex-work", "skills")), "missing");

  const cov = skillCoverage({ settings });
  const codexWork = cov.find((a) => a.label === "Codex Work");
  assert.equal(codexWork.status, "missing");
  assert.equal(codexWork.removed, true);
  assert.ok(!JSON.stringify(cov).includes(home), "state keys never leak into coverage");

  // A broken symlink (e.g. repo moved) is repaired, not treated as a manual removal.
  const newSkill = path.join(home, ".claude-new", "skills", SKILL_NAME);
  fs.unlinkSync(newSkill);
  fs.symlinkSync(path.join(home, "moved-away"), newSkill, process.platform === "win32" ? "junction" : "dir");
  const repaired = syncSkillTargets(settings);
  assert.ok(repaired.some((r) => r.changed && r.labels.includes("claude-new")));
  assert.equal(skillStatus(path.join(home, ".claude-new", "skills")), "installed");

  // Explicit reinstall puts back a previously removed account and clears the skip.
  const reinstalled = installSkillEverywhere(settings);
  assert.ok(reinstalled.some((r) => r.changed && r.labels.includes("Codex Work")));
  assert.equal(skillStatus(path.join(home, ".codex-work", "skills")), "installed");
  assert.equal(skillCoverage({ settings }).find((a) => a.label === "Codex Work").removed, undefined);
});

test("auto-sync upgrades cleanly when state file is missing but skill is already installed", () => {
  const stateFile = path.join(home, ".state", "skill-state.json");
  assert.ok(fs.existsSync(stateFile));
  fs.unlinkSync(stateFile);

  fs.mkdirSync(path.join(home, ".claude-upgrade", "projects"), { recursive: true });
  const upgraded = syncSkillTargets(settings);
  assert.ok(upgraded.some((r) => r.changed && r.labels.includes("claude-upgrade")));
  assert.equal(skillStatus(path.join(home, ".claude-upgrade", "skills")), "installed");
  assert.ok(fs.existsSync(stateFile));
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
