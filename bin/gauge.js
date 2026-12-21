#!/usr/bin/env node
// Agent Gauge unified CLI (`gauge` / `agent-gauge`).
// Works cross-platform on macOS, Linux, and Windows (Node >= 22.13).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function runNode(scriptRelPath, args = []) {
  const scriptPath = path.join(REPO_ROOT, scriptRelPath);
  const child = spawn(process.execPath, [scriptPath, ...args], {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: "inherit",
  });
  child.on("error", (err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
  child.on("close", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? 0);
  });
}

function installSkillInto(source, targetDir) {
  const target = path.join(targetDir, "usage-limits");
  fs.mkdirSync(targetDir, { recursive: true });
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() && path.resolve(path.dirname(target), fs.readlinkSync(target)) === source) {
      return { target, status: "already installed" };
    }
    return { target, status: "already exists (left untouched)" };
  } catch {
    try {
      fs.symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
      return { target, status: "installed (symlink)" };
    } catch {
      fs.cpSync(source, target, { recursive: true });
      return { target, status: "installed (copy)" };
    }
  }
}

function cmdSkill(rest) {
  const sub = rest[0] ?? "install";
  const source = path.join(REPO_ROOT, "skills", "usage-limits");
  if (sub === "path") {
    console.log(source);
    return;
  }
  if (sub !== "install") {
    console.log("Usage: gauge skill install | path");
    return;
  }
  const home = os.homedir();
  const targets = [path.join(home, ".agents", "skills")];
  if (fs.existsSync(path.join(home, ".claude"))) targets.push(path.join(home, ".claude", "skills"));
  if (fs.existsSync(path.join(home, ".codex"))) targets.push(path.join(home, ".codex", "skills"));
  for (const dir of targets) {
    const res = installSkillInto(source, dir);
    console.log(`  ${res.status}: ${res.target}`);
  }
}

function runSelfUpdate() {
  if (process.env.AGENT_GAUGE_MANAGED_INSTALL !== "1") {
    console.log("Running from a local checkout. To update, run:\n  git pull && npm install && gauge deploy");
    return;
  }
  const home = process.env.AGENT_GAUGE_HOME || path.dirname(REPO_ROOT);
  let meta = {};
  try {
    meta = JSON.parse(fs.readFileSync(path.join(home, "install.json"), "utf8"));
  } catch {
    // Ignore missing metadata.
  }
  const env = {
    ...process.env,
    AGENT_GAUGE_HOME: home,
    ...(meta.binDir && !process.env.AGENT_GAUGE_BIN_DIR ? { AGENT_GAUGE_BIN_DIR: meta.binDir } : {}),
    ...(meta.repo && !process.env.AGENT_GAUGE_REPO ? { AGENT_GAUGE_REPO: meta.repo } : {}),
    ...(meta.ref && !process.env.AGENT_GAUGE_REF ? { AGENT_GAUGE_REF: meta.ref } : {}),
  };
  if (process.platform === "win32") {
    const installer = fs.existsSync(path.join(home, "install.ps1"))
      ? path.join(home, "install.ps1")
      : path.join(REPO_ROOT, "install.ps1");
    const child = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installer], {
      env,
      stdio: "inherit",
    });
    child.on("close", (code) => process.exit(code ?? 0));
    return;
  }
  const installer = fs.existsSync(path.join(home, "install.sh"))
    ? path.join(home, "install.sh")
    : path.join(REPO_ROOT, "install.sh");
  const child = spawn("bash", [installer], { env, stdio: "inherit" });
  child.on("close", (code) => process.exit(code ?? 0));
}

function cmdWidget(rest) {
  const sub = rest[0] ?? "install";
  if (process.platform === "darwin") {
    const dir = path.join(REPO_ROOT, "widgets", "macos");
    const appPath = path.join(dir, "build", "Build", "Products", "Release", "Agent Gauge.app");
    const installDir = path.join(os.homedir(), "Applications");
    const installedApp = path.join(installDir, "Agent Gauge.app");
    if (sub === "open" && fs.existsSync(installedApp)) {
      spawn("open", [installedApp], { stdio: "inherit" });
      return;
    }
    const buildCmd =
      `set -euo pipefail; cd "${dir}"; xcodegen generate; ` +
      `xcodebuild -project AgentGauge.xcodeproj -scheme AgentGauge -configuration Release -derivedDataPath build ` +
      `CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO build; ` +
      `mkdir -p "${installDir}"; rm -rf "${installedApp}"; cp -R "${appPath}" "${installedApp}"; ` +
      `echo "Installed ${installedApp}"; open "${installedApp}"`;
    const child = spawn("bash", ["-lc", buildCmd], { stdio: "inherit" });
    child.on("close", (code) => process.exit(code ?? 0));
    return;
  }
  if (process.platform === "win32") {
    const proj = path.join(REPO_ROOT, "widgets", "windows", "AgentGauge.Desktop", "AgentGauge.Desktop.csproj");
    const outDir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "agent-gauge", "widget");
    const args = sub === "card"
      ? ["run", "--project", proj, "--", "--print-adaptive-card"]
      : ["publish", proj, "-c", "Release", "-o", outDir];
    const child = spawn("dotnet", args, { stdio: "inherit" });
    child.on("close", (code) => {
      if (code === 0 && sub !== "card") {
        const exe = path.join(outDir, "AgentGaugeWidget.exe");
        console.log(`Installed ${exe}`);
        spawn(exe, [], { detached: true, stdio: "ignore" }).unref();
      }
      process.exit(code ?? 0);
    });
    return;
  }
  console.log("Native desktop widgets are available on macOS (WidgetKit + Menu Bar) and Windows (WPF + System Tray).");
}

function printHelp() {
  console.log(`Agent Gauge — private AI coding usage, cost & plan-limits dashboard

Usage:
  gauge start [--port 4789]               Run local dashboard (http://127.0.0.1:4789)
  gauge host [--account <id> --domain ..] One-command self-host on Cloudflare Workers + D1
  gauge deploy                            Apply D1 migrations and redeploy your Worker
  gauge destroy                           Delete your Cloudflare Worker and D1 database
  gauge limits [--provider <p>] [--json]  Check live remaining quota across all harnesses
  gauge best [--provider <p>] [--json]    List available providers ordered by soonest reset
  gauge usage [--days 1|7|30|90] [--json] Show cost and token summary
  gauge sync <configure|push|watch|status|install-service|uninstall-service>
  gauge skill install                     Install usage-limits skill into local agents
  gauge widget [install|open]             Build and launch native macOS / Windows desktop widget
  gauge site deploy [--account <id>]      Deploy the public landing + installer Worker
  gauge self-update                       Update a managed no-clone installation
  gauge version                           Print version`);
}

const [command = "help", ...rest] = process.argv.slice(2);

if (command === "start" || command === "serve" || command === "local") {
  runNode("src/server.js", rest);
} else if (command === "host" || command === "init") {
  runNode("src/cf-setup.js", ["init", ...rest]);
} else if (command === "deploy" || command === "upgrade") {
  runNode("src/cf-setup.js", ["deploy", ...rest]);
} else if (command === "destroy") {
  runNode("src/cf-setup.js", ["destroy", ...rest]);
} else if (command === "site") {
  runNode("src/cf-setup.js", ["site", ...rest]);
} else if (command === "sync") {
  runNode("src/sync.js", rest.length ? rest : ["push"]);
} else if (command === "limits" || command === "best" || command === "usage" || command === "whoami") {
  runNode("skills/usage-limits/scripts/usage-limits.mjs", [command, ...rest]);
} else if (command === "skill") {
  cmdSkill(rest);
} else if (command === "widget") {
  cmdWidget(rest);
} else if (command === "self-update" || command === "update") {
  runSelfUpdate();
} else if (command === "version" || command === "-v" || command === "--version") {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  console.log(`agent-gauge ${pkg.version}`);
} else {
  printHelp();
}
