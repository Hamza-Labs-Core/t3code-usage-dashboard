import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = os.homedir();

function resolveStateDir() {
  if (process.env.AGENT_GAUGE_STATE_DIR) return path.resolve(process.env.AGENT_GAUGE_STATE_DIR);
  if (process.env.DASHBOARD_STATE_DIR) return path.resolve(process.env.DASHBOARD_STATE_DIR);
  if (process.platform === "darwin") {
    const legacy = path.join(home, "Library", "Application Support", "usage-dashboard");
    const modern = path.join(home, "Library", "Application Support", "agent-gauge");
    return fs.existsSync(legacy) && !fs.existsSync(modern) ? legacy : modern;
  }
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return path.join(base, "agent-gauge");
  }
  const xdgData = process.env.XDG_DATA_HOME || path.join(home, ".local", "share");
  return path.join(xdgData, "agent-gauge");
}

function resolveOpenCodeDataDir() {
  if (process.env.OPENCODE_DATA_DIR) return path.resolve(process.env.OPENCODE_DATA_DIR);
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return path.join(base, "opencode");
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "opencode");
}

const t3Home = path.resolve(process.env.T3CODE_HOME ?? path.join(home, ".t3"));
const claudeHome = path.resolve(process.env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude"));
const codexHome = path.resolve(process.env.CODEX_HOME ?? path.join(home, ".codex"));
const opencodeData = resolveOpenCodeDataDir();
const geminiHome = path.resolve(process.env.GEMINI_HOME ?? path.join(home, ".gemini"));
const kimiHome = path.resolve(process.env.KIMI_CODE_HOME ?? path.join(home, ".kimi-code"));

export const config = {
  home,
  t3Home,
  t3Userdata: path.join(t3Home, "userdata"),
  t3Cache: path.join(t3Home, "caches"),
  claudeHome,
  claudeProjects: path.join(claudeHome, "projects"),
  codexHome,
  codexSessions: path.join(codexHome, "sessions"),
  opencodeData,
  opencodeDb: path.join(opencodeData, "opencode.db"),
  geminiHome,
  kimiHome,
  kimiSessions: path.join(kimiHome, "sessions"),
  legacyKimiSessions: path.join(home, ".kimi", "sessions"),
  liveLimits: process.env.DASHBOARD_LIVE_LIMITS !== "0",
  // Agent Gauge's own state; never inside a provider's or T3's directories.
  stateDir: resolveStateDir(),
};
