// Where each coding agent looks for skills, and whether usage-limits is installed there.
// Shared by the CLI, Cloudflare setup, the sync client, and the local dashboard.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expandHome, instanceEnvValue, readT3Settings } from "./collectors.js";
import { config } from "./config.js";
import { safeError, stat } from "./util.js";

export const SKILL_NAME = "usage-limits";
export const SKILL_SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", SKILL_NAME);

const SHARED_DIR = path.join(config.home, ".agents", "skills");
const isDir = (dir) => Boolean(stat(dir)?.isDirectory());

function realpath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

// One entry per installed agent account. Claude and Codex keep skills per account folder;
// the others read one folder for the whole machine.
export function skillTargets(settings = readT3Settings()) {
  const targets = [];
  const seen = new Set();
  const add = (provider, id, label, dir, extra = {}) => targets.push({ provider, id, label, dir, ...extra });
  const addHome = (provider, id, label, homeDir) => {
    const key = `${provider}\0${realpath(homeDir) ?? homeDir}`;
    if (!isDir(homeDir) || seen.has(key)) return;
    seen.add(key);
    add(provider, id, label, path.join(homeDir, "skills"));
  };

  const instances = Object.entries(settings?.providerInstances ?? {}).filter(
    ([, instance]) => instance && typeof instance === "object" && instance.enabled !== false,
  );
  const named = (driver) => instances.filter(([, instance]) => instance.driver === driver);

  const homes = [
    { provider: "claude", driver: "claudeAgent", env: "CLAUDE_CONFIG_DIR", base: ".claude", label: "Claude", current: config.claudeHome },
    { provider: "codex", driver: "codex", env: "CODEX_HOME", base: ".codex", label: "Codex", current: config.codexHome },
  ];
  for (const { provider, driver, env, base, label, current } of homes) {
    const defaultHome = path.join(config.home, base);
    for (const [id, instance] of named(driver)) {
      const dir = expandHome(instanceEnvValue(id, instance, env)) ?? expandHome(instance.config?.homePath);
      if (dir) addHome(provider, id, instance.displayName || id, dir);
    }
    addHome(provider, driver, settings?.providerInstances?.[driver]?.displayName || label, defaultHome);
    // Accounts used outside T3 Code: the active folder, plus siblings such as ~/.claude-work.
    addHome(provider, `${provider}:${path.basename(current)}`, path.basename(current).replace(/^\.+/, ""), current);
    let siblings = [];
    try {
      siblings = fs.readdirSync(config.home).filter((name) => name.startsWith(`${base}-`) || name.startsWith(`${base}_`)).sort();
    } catch {
      // Home folder is not readable.
    }
    for (const name of siblings) {
      const dir = path.join(config.home, name);
      if (isDir(path.join(dir, provider === "claude" ? "projects" : "sessions"))) {
        addHome(provider, `${provider}:${name}`, name.slice(1), dir);
      }
    }
  }

  const addShared = (provider, label, matches, detected, dir, extra) => {
    if (matches.length) {
      for (const [id, instance] of matches) add(provider, id, instance.displayName || label, dir, extra);
    } else if (detected) {
      add(provider, provider, label, dir, extra);
    }
  };
  const acp = (agentId) => named("acpRegistry").filter(([, instance]) => instance.config?.agentId === agentId);
  const antigravityConfig = path.join(config.geminiHome, "config");

  addShared("opencode", "OpenCode", named("opencode"), isDir(config.opencodeData), SHARED_DIR);
  addShared("antigravity", "Antigravity", named("antigravity"),
    ["antigravity", "antigravity-cli", "antigravity-acp"].some((name) => isDir(path.join(config.geminiHome, name))),
    isDir(antigravityConfig) ? path.join(antigravityConfig, "skills") : SHARED_DIR);
  addShared("gemini", "Gemini CLI", [], Boolean(stat(path.join(config.geminiHome, "settings.json"))), SHARED_DIR);
  addShared("kimi", "Kimi Code", acp("kimi-code"), isDir(config.kimiHome), SHARED_DIR);
  // The GLM agent only offers skills as typed commands, from the default Claude folder.
  addShared("zai", "Z.ai / GLM", acp("glm-acp-agent"), false, path.join(config.home, ".claude", "skills"), { typed: true });

  const handled = new Set(["claudeAgent", "codex", "opencode", "antigravity"]);
  for (const [id, instance] of instances) {
    if (handled.has(instance.driver)) continue;
    if (instance.driver === "acpRegistry" && ["kimi-code", "glm-acp-agent"].includes(instance.config?.agentId)) continue;
    const provider = String(instance.driver === "acpRegistry" ? instance.config?.agentId ?? "acp" : instance.driver ?? "other");
    // We have not confirmed where these look, so use the cross-tool folder and say so.
    add(provider, id, instance.displayName || id, SHARED_DIR, { unconfirmed: true });
  }
  return targets;
}

const readSkillDoc = (dir) => {
  try {
    return fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
  } catch {
    return null;
  }
};

// installed: this skill. different: something else (or an old copy) is there. missing: nothing usable.
export function skillStatus(dir, source = SKILL_SOURCE) {
  const target = path.join(dir, SKILL_NAME);
  const resolved = realpath(target);
  if (!resolved) return "missing";
  if (resolved === realpath(source)) return "installed";
  const script = path.join("scripts", "usage-limits.mjs");
  const same = readSkillDoc(target) === readSkillDoc(source) &&
    stat(path.join(target, script))?.size === stat(path.join(source, script))?.size;
  return same ? "installed" : "different";
}

export function installSkillInto(dir, source = SKILL_SOURCE) {
  const target = path.join(dir, SKILL_NAME);
  const before = skillStatus(dir, source);
  if (before !== "missing") return { target, status: before, changed: false };
  fs.mkdirSync(dir, { recursive: true });
  // Reaching here with a link present means it points nowhere, e.g. the app was moved.
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(target);
  try {
    fs.symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
  } catch {
    fs.cpSync(source, target, { recursive: true, errorOnExist: true, force: false });
  }
  return { target, status: "installed", changed: true };
}

export function installSkillEverywhere(settings = readT3Settings(), source = SKILL_SOURCE) {
  const folders = new Map([[SHARED_DIR, ["Shared agents folder"]]]);
  for (const { dir, label } of skillTargets(settings)) {
    if (!folders.has(dir)) folders.set(dir, []);
    folders.get(dir).push(label);
  }
  return [...folders].map(([dir, labels]) => {
    try {
      return { labels, ...installSkillInto(dir, source) };
    } catch (error) {
      return { labels, target: path.join(dir, SKILL_NAME), status: "failed", changed: false, error: safeError(error) };
    }
  });
}

export const tildePath = (file) =>
  file === config.home || file.startsWith(config.home + path.sep) ? `~${file.slice(config.home.length)}` : file;

// Folder paths stay on this machine unless asked for.
export function skillCoverage({ settings = readT3Settings(), includePaths = false } = {}) {
  return skillTargets(settings).map(({ dir, provider, id, label, typed, unconfirmed }) => ({
    id,
    provider,
    label,
    status: skillStatus(dir),
    ...(typed ? { typed: true } : {}),
    ...(unconfirmed ? { unconfirmed: true } : {}),
    ...(includePaths ? { folder: tildePath(dir) } : {}),
  }));
}

export function printSkillResults(results) {
  const words = { installed: "already installed", different: "a different version is there (left untouched)" };
  for (const r of results) {
    const text = r.changed ? "installed" : r.status === "failed" ? `failed: ${r.error}` : words[r.status];
    console.log(`  ${r.labels.join(", ")}: ${text}\n    ${tildePath(r.target)}`);
  }
}
