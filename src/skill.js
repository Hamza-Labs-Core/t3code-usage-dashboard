// Where each coding agent looks for skills, and whether usage-limits is installed there.
// Shared by the CLI, Cloudflare setup, the sync client, and the local dashboard.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expandHome, instanceEnvValue, readT3Settings } from "./collectors.js";
import { config } from "./config.js";
import { readJson, safeError, stat } from "./util.js";

export const SKILL_NAME = "usage-limits";
export const SKILL_SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", SKILL_NAME);

const SHARED_DIR = path.join(config.home, ".agents", "skills");
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isDir = (dir) => Boolean(stat(dir)?.isDirectory());
const skillStateFile = () => path.join(config.stateDir, "skill-state.json");

function realpath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

// Stable key for a skills directory even before the skills/ subfolder exists.
function dirKey(dir) {
  const resolved = realpath(dir);
  if (resolved) return resolved;
  const parent = realpath(path.dirname(dir));
  return parent ? path.join(parent, path.basename(dir)) : path.resolve(dir);
}

function isDanglingSymlink(target) {
  return Boolean(fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink());
}

function cleanDirMap(value) {
  const map = Object.create(null);
  if (!value || typeof value !== "object" || Array.isArray(value)) return map;
  for (const [key, ts] of Object.entries(value)) {
    if (!FORBIDDEN_KEYS.has(key) && typeof ts === "string") map[key] = ts;
  }
  return map;
}

function readSkillState() {
  const raw = readJson(skillStateFile(), null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return {
    version: 1,
    autoInstall: raw.autoInstall !== false,
    installed: cleanDirMap(raw.installed),
    removed: cleanDirMap(raw.removed),
  };
}

function writeSkillState(state) {
  const file = skillStateFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({
    version: 1,
    autoInstall: state.autoInstall !== false,
    installed: state.installed,
    removed: state.removed,
  }, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

function targetFolders(settings) {
  const folders = new Map([[dirKey(SHARED_DIR), { dir: SHARED_DIR, labels: ["Shared agents folder"] }]]);
  for (const { dir, label } of skillTargets(settings)) {
    const key = dirKey(dir);
    if (!folders.has(key)) folders.set(key, { dir, labels: [] });
    folders.get(key).labels.push(label);
  }
  return folders;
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
  const nowIso = new Date().toISOString();
  const state = readSkillState() ?? {
    version: 1,
    autoInstall: true,
    installed: Object.create(null),
    removed: Object.create(null),
  };
  state.autoInstall = true;

  const results = [...targetFolders(settings)].map(([key, { dir, labels }]) => {
    try {
      const res = installSkillInto(dir, source);
      if (res.status === "installed") {
        state.installed[key] = res.changed ? nowIso : (state.installed[key] ?? nowIso);
        delete state.removed[key];
      }
      return { labels, ...res };
    } catch (error) {
      return { labels, target: path.join(dir, SKILL_NAME), status: "failed", changed: false, error: safeError(error) };
    }
  });

  try {
    writeSkillState(state);
  } catch {
    // Best-effort state persistence; install results still stand.
  }
  return results;
}

// Automatically installs the skill into newly discovered account folders while
// respecting accounts where the user manually removed it.
export function syncSkillTargets(settings = readT3Settings(), source = SKILL_SOURCE) {
  const folders = targetFolders(settings);
  let state = readSkillState();
  let dirty = false;

  if (!state) {
    const anyInstalled = [...folders.values()].some(({ dir }) => skillStatus(dir, source) === "installed");
    if (!anyInstalled) return [];
    state = {
      version: 1,
      autoInstall: true,
      installed: Object.create(null),
      removed: Object.create(null),
    };
    dirty = true;
  }

  if (state.autoInstall === false) return [];

  const nowIso = new Date().toISOString();
  const results = [];

  for (const [key, { dir, labels }] of folders) {
    const target = path.join(dir, SKILL_NAME);
    const status = skillStatus(dir, source);

    if (status === "installed") {
      if (!state.installed[key]) {
        state.installed[key] = nowIso;
        dirty = true;
      }
      if (state.removed[key]) {
        delete state.removed[key];
        dirty = true;
      }
      results.push({ labels, target, status: "installed", changed: false });
      continue;
    }

    if (status === "different") {
      results.push({ labels, target, status: "different", changed: false });
      continue;
    }

    // status === "missing"
    if (isDanglingSymlink(target)) {
      // A broken symlink means the repo moved, not that the user removed it.
      try {
        const res = installSkillInto(dir, source);
        if (res.status === "installed") {
          state.installed[key] = nowIso;
          delete state.removed[key];
          dirty = true;
        }
        results.push({ labels, ...res });
      } catch (error) {
        results.push({ labels, target, status: "failed", changed: false, error: safeError(error) });
      }
      continue;
    }

    if (state.removed[key]) {
      results.push({ labels, target, status: "skipped", changed: false });
      continue;
    }

    if (state.installed[key]) {
      // We previously installed it here and now it is gone: remember the manual removal.
      delete state.installed[key];
      state.removed[key] = nowIso;
      dirty = true;
      results.push({ labels, target, status: "skipped", changed: false });
      continue;
    }

    // Never seen before: install automatically for this new account.
    try {
      const res = installSkillInto(dir, source);
      if (res.status === "installed") {
        state.installed[key] = nowIso;
        dirty = true;
      }
      results.push({ labels, ...res });
    } catch (error) {
      results.push({ labels, target, status: "failed", changed: false, error: safeError(error) });
    }
  }

  if (dirty) {
    try {
      writeSkillState(state);
    } catch {
      // Best-effort state persistence.
    }
  }
  return results;
}

export const tildePath = (file) =>
  file === config.home || file.startsWith(config.home + path.sep) ? `~${file.slice(config.home.length)}` : file;

// Folder paths stay on this machine unless asked for.
export function skillCoverage({ settings = readT3Settings(), includePaths = false } = {}) {
  const state = readSkillState();
  return skillTargets(settings).map(({ dir, provider, id, label, typed, unconfirmed }) => {
    const status = skillStatus(dir);
    const key = dirKey(dir);
    const removed = status === "missing" && !isDanglingSymlink(path.join(dir, SKILL_NAME)) &&
      Boolean(state?.removed?.[key] || state?.installed?.[key]);
    return {
      id,
      provider,
      label,
      status,
      ...(removed ? { removed: true } : {}),
      ...(typed ? { typed: true } : {}),
      ...(unconfirmed ? { unconfirmed: true } : {}),
      ...(includePaths ? { folder: tildePath(dir) } : {}),
    };
  });
}

export function printSkillResults(results) {
  const words = { installed: "already installed", different: "a different version is there (left untouched)" };
  for (const r of results) {
    const text = r.changed ? "installed" : r.status === "failed" ? `failed: ${r.error}` : words[r.status];
    console.log(`  ${r.labels.join(", ")}: ${text}\n    ${tildePath(r.target)}`);
  }
}
