#!/usr/bin/env bash
# Agent Gauge cross-platform installer (macOS & Linux).
# Usage:
#   curl -fsSL https://<your-site>/install.sh | bash
# Optional env vars:
#   AGENT_GAUGE_HOME         Install directory (default: $HOME/.agent-gauge)
#   AGENT_GAUGE_BIN_DIR      Bin directory for `gauge` / `agent-gauge` (default: $HOME/.local/bin)
#   AGENT_GAUGE_REPO         GitHub owner/repo (default: Hamza-Labs-Core/t3code-usage-dashboard)
#   AGENT_GAUGE_REF          Branch or tag (default: main)
#   AGENT_GAUGE_TARBALL_URL  Direct tarball URL (https://, file://, or loopback http://)
#   AGENT_GAUGE_CONNECT_URL  Dashboard URL to pair immediately after install (runs `gauge connect`)
set -euo pipefail

AGENT_GAUGE_HOME="${AGENT_GAUGE_HOME:-$HOME/.agent-gauge}"
AGENT_GAUGE_BIN_DIR="${AGENT_GAUGE_BIN_DIR:-$HOME/.local/bin}"
AGENT_GAUGE_REPO="${AGENT_GAUGE_REPO:-Hamza-Labs-Core/t3code-usage-dashboard}"
AGENT_GAUGE_REF="${AGENT_GAUGE_REF:-main}"
AGENT_GAUGE_TARBALL_URL="${AGENT_GAUGE_TARBALL_URL:-}"
AGENT_GAUGE_CONNECT_URL="${AGENT_GAUGE_CONNECT_URL:-}"
AGENT_GAUGE_SKIP_NPM="${AGENT_GAUGE_SKIP_NPM:-0}"

TOTAL_STEPS=5
if [ -n "$AGENT_GAUGE_CONNECT_URL" ]; then TOTAL_STEPS=6; fi

say() { printf '%s\n' "$*"; }
step() { printf '[%s/%s] %s\n' "$1" "$TOTAL_STEPS" "$2"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

step 1 "Checking Node.js and required tools..."
command -v node >/dev/null 2>&1 || die "Node.js >= 22.13.0 is required. Install from https://nodejs.org"
if ! node -e 'const [maj, min] = process.versions.node.split(".").map(Number); if (maj < 22 || (maj === 22 && min < 13)) process.exit(1);'; then
  die "Node.js >= 22.13.0 is required (found $(node -v))."
fi
command -v npm >/dev/null 2>&1 || die "npm is required."
command -v tar >/dev/null 2>&1 || die "tar is required."
say "  Found Node.js $(node -v)"

if ! node -e 'if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(process.argv[1]) || process.argv[1].includes("..")) process.exit(1);' -- "$AGENT_GAUGE_REPO"; then
  die "Invalid AGENT_GAUGE_REPO: $AGENT_GAUGE_REPO"
fi
if ! node -e 'if (!/^[A-Za-z0-9._\/-]+$/.test(process.argv[1]) || process.argv[1].includes("..")) process.exit(1);' -- "$AGENT_GAUGE_REF"; then
  die "Invalid AGENT_GAUGE_REF: $AGENT_GAUGE_REF"
fi

if [ -n "$AGENT_GAUGE_TARBALL_URL" ]; then
  TARBALL_URL="$AGENT_GAUGE_TARBALL_URL"
else
  if [[ "$AGENT_GAUGE_REF" == v* ]]; then
    TARBALL_URL="https://github.com/${AGENT_GAUGE_REPO}/archive/refs/tags/${AGENT_GAUGE_REF}.tar.gz"
  else
    TARBALL_URL="https://github.com/${AGENT_GAUGE_REPO}/archive/refs/heads/${AGENT_GAUGE_REF}.tar.gz"
  fi
fi

if ! node -e '
  const u = new URL(process.argv[1]);
  const lo = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(u.hostname);
  if (u.protocol === "https:" || u.protocol === "file:" || (u.protocol === "http:" && lo)) process.exit(0);
  process.exit(1);
' -- "$TARBALL_URL"; then
  die "Refusing insecure tarball URL: $TARBALL_URL"
fi

AGENT_GAUGE_HOME="$(node -e 'process.stdout.write(require("node:path").resolve(process.argv[1]))' -- "$AGENT_GAUGE_HOME")"
AGENT_GAUGE_BIN_DIR="$(node -e 'process.stdout.write(require("node:path").resolve(process.argv[1]))' -- "$AGENT_GAUGE_BIN_DIR")"

mkdir -p "$AGENT_GAUGE_HOME" "$AGENT_GAUGE_BIN_DIR"
chmod 700 "$AGENT_GAUGE_HOME"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/agent-gauge-install.XXXXXX")"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

ARCHIVE="$TMP_DIR/agent-gauge.tar.gz"
step 2 "Downloading Agent Gauge (${AGENT_GAUGE_REF})..."
case "$TARBALL_URL" in
  file://*)
    LOCAL_FILE="$(node -e 'process.stdout.write(require("node:url").fileURLToPath(process.argv[1]))' -- "$TARBALL_URL")"
    cp "$LOCAL_FILE" "$ARCHIVE"
    ;;
  *)
    command -v curl >/dev/null 2>&1 || die "curl is required."
    if [ -t 2 ]; then
      curl -fL --progress-bar --max-filesize 52428800 --proto '=https,http' -H "User-Agent: agent-gauge-installer" "$TARBALL_URL" -o "$ARCHIVE"
    else
      curl -fsSL --max-filesize 52428800 --proto '=https,http' -H "User-Agent: agent-gauge-installer" "$TARBALL_URL" -o "$ARCHIVE"
    fi
    ;;
esac

step 3 "Extracting files..."
EXTRACT_DIR="$TMP_DIR/extract"
mkdir -p "$EXTRACT_DIR"
tar -xzf "$ARCHIVE" -C "$EXTRACT_DIR"
SRC_DIR="$(find "$EXTRACT_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
[ -n "$SRC_DIR" ] && [ -f "$SRC_DIR/bin/gauge.js" ] || die "Archive did not contain Agent Gauge sources."

if [ "$AGENT_GAUGE_SKIP_NPM" != "1" ]; then
  step 4 "Installing runtime dependencies..."
  (cd "$SRC_DIR" && npm install --omit=dev --no-audit --no-fund >/dev/null)
else
  step 4 "Skipping runtime dependencies (AGENT_GAUGE_SKIP_NPM=1)."
fi

step 5 "Installing gauge CLI..."
APP_DIR="$AGENT_GAUGE_HOME/app"
STAGE_DIR="$AGENT_GAUGE_HOME/app.next.$$"
rm -rf "$STAGE_DIR"
mv "$SRC_DIR" "$STAGE_DIR"
if [ -d "$APP_DIR" ]; then
  rm -rf "$AGENT_GAUGE_HOME/app.prev.$$"
  mv "$APP_DIR" "$AGENT_GAUGE_HOME/app.prev.$$"
fi
mv "$STAGE_DIR" "$APP_DIR"
rm -rf "$AGENT_GAUGE_HOME/app.prev.$$"
chmod +x "$APP_DIR/bin/gauge.js"
cp "$APP_DIR/install.sh" "$AGENT_GAUGE_HOME/install.sh" 2>/dev/null || true

node -e '
  const fs = require("node:fs");
  const [metaPath, home, binDir, repo, ref] = process.argv.slice(1);
  fs.writeFileSync(metaPath, JSON.stringify({ home, binDir, repo, ref, updatedAt: new Date().toISOString() }, null, 2) + "\n", { mode: 0o600 });
' -- "$AGENT_GAUGE_HOME/install.json" "$AGENT_GAUGE_HOME" "$AGENT_GAUGE_BIN_DIR" "$AGENT_GAUGE_REPO" "$AGENT_GAUGE_REF"

install_shim() {
  local name="$1"
  local target="$AGENT_GAUGE_BIN_DIR/$name"
  if [ -e "$target" ] && ! grep -Fq "# managed-by-agent-gauge-installer" "$target" 2>/dev/null; then
    say "  Skipping $target (existing file not managed by Agent Gauge)."
    return 0
  fi
  cat > "$target" <<EOF
#!/usr/bin/env bash
# managed-by-agent-gauge-installer
export AGENT_GAUGE_MANAGED_INSTALL=1
export AGENT_GAUGE_HOME="$AGENT_GAUGE_HOME"
exec node "$APP_DIR/bin/gauge.js" "\$@"
EOF
  chmod +x "$target"
}

install_shim "gauge"
install_shim "agent-gauge"

say ""
say "Installed Agent Gauge to $APP_DIR"
case ":$PATH:" in
  *":$AGENT_GAUGE_BIN_DIR:"*) ;;
  *)
    say "Add to your PATH (e.g. ~/.zshrc or ~/.bashrc):"
    say "  export PATH=\"$AGENT_GAUGE_BIN_DIR:\$PATH\""
    ;;
esac

if [ -n "$AGENT_GAUGE_CONNECT_URL" ]; then
  say ""
  step 6 "Connecting this machine to $AGENT_GAUGE_CONNECT_URL..."
  "$AGENT_GAUGE_BIN_DIR/gauge" connect "$AGENT_GAUGE_CONNECT_URL"
else
  say ""
  say "Quick commands:"
  say "  gauge connect https://<your-dashboard>  # Pair this machine in one click"
  say "  gauge start                             # Local dashboard at http://127.0.0.1:4789"
  say "  gauge host                              # 1-command self-host on Cloudflare + sync + agent skill"
  say "  gauge best                              # Check which AI providers have quota headroom right now"
fi
