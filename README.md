# Agent Gauge

A private, self-hosted dashboard and CLI for AI coding usage, cost, and live plan limits across every harness. Works **locally** (`127.0.0.1:4789`) or **self-hosted on Cloudflare Workers + D1** (Free plan compatible) with background multi-machine sync and an agent skill (`usage-limits`) so your agents can check remaining quota before starting work.

## Supported harnesses (standalone or via T3 Code)

| Harness | Usage | Live limits | Notes |
|---|---|---|---|
| **T3 Code** | Scan cache + SQLite state | Cached + live | Multi-account support |
| **Claude Code** | `~/.claude/projects/**/*.jsonl` | OAuth usage API | Works without T3 Code |
| **Codex CLI** | `~/.codex/sessions/**/*.jsonl` | Session `rate_limits` | Works on macOS, Linux, Windows |
| **OpenCode** | `opencode.db` (`session_message` / `message`) | OpenCode live API / Go API | Works without T3 Code |
| **Antigravity / Gemini** | Via T3 state | Quota API (token / Keychain) | Works standalone or via T3 |
| **Kimi Code** | `~/.kimi-code/sessions` | Kimi OAuth / API | Works without T3 Code |
| **Z.ai / GLM** | Via T3 state | Z.ai quota API (`Z_AI_API_KEY`) | Works standalone or via T3 |

## Install (all platforms)

Requires **Node.js `>= 22.13`**.

**macOS & Linux:**
```bash
curl -fsSL https://raw.githubusercontent.com/Hamza-Labs-Core/t3code-usage-dashboard/main/install.sh | bash
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/Hamza-Labs-Core/t3code-usage-dashboard/main/install.ps1 | iex
```

*(Once your landing site Worker is deployed, users can install directly from `https://<your-site>/install.sh` and `https://<your-site>/install.ps1`.)*

## Quick commands

```bash
gauge start                          # Run local dashboard at http://127.0.0.1:4789
gauge host                           # 1-command self-host on Cloudflare + sync service + agent skill
gauge connect https://<your-worker>  # Pair another machine in one click via browser approval
gauge best                           # List available providers ordered by soonest limit reset
gauge limits                         # Show all providers and remaining quota windows
gauge skill install                  # Install the usage-limits skill for every agent account
gauge skill status                   # Show which agent accounts have it
```

### What `gauge host` does automatically
1. Signs into Cloudflare (`wrangler login` if needed) and creates/reuses your D1 database (`cloudflare/wrangler.jsonc`, gitignored).
2. Applies D1 migrations, prompts once for your owner passphrase (PBKDF2-SHA256 hashed locally, uploaded as `OWNER_PASSPHRASE_HASH`), and deploys your private Worker. Setup can be rerun safely: finished steps are skipped, including the passphrase (`--reset-passphrase` changes it).
3. Mints two revocable least-privilege tokens (`sync` and `limits:read`), stores them in macOS Keychain (or mode `0600` config files), installs the `usage-limits` skill, pushes an initial snapshot, and installs a background sync service (macOS LaunchAgent, Linux systemd user unit, or Windows Scheduled Task).

### Agent skill coverage

`gauge skill install` covers every account it finds: each Claude and Codex folder (T3 Code accounts and folders such as `~/.claude-work`), OpenCode, Antigravity, Gemini CLI, Kimi Code, and the GLM agent. Once installed, the background sync automatically installs the skill into any new accounts you add later, while leaving alone any account you removed it from manually. The dashboard's **Skill** page (`/#skill`) shows what is installed on each machine; the local dashboard can also install it.

### Day-2 & multi-machine commands

```bash
gauge self-update                                      # Update a no-clone install in place
gauge deploy                                           # Apply new migrations & redeploy Worker
gauge destroy                                          # Remove your Cloudflare Worker & D1 database
gauge connect https://<your-worker>                    # Connect a second machine in one click via browser
gauge sync configure --url https://<your-worker>       # Manual sync token setup
gauge sync install-service                             # Start background sync on login (macOS/Linux/Windows)
gauge sync status                                      # Verify sync connection
gauge site deploy                                      # Deploy the public landing + installer Worker (site/)
gauge widget                                           # Build & launch native macOS / Windows desktop widget
```

## Native macOS & Windows widgets

Both widgets read directly from your local server (`http://127.0.0.1:4789`) or self-hosted Cloudflare Worker (`GET /api/widget` with `limits:read` or `usage:read` Bearer token), auto-discovering settings saved by `gauge host`:

- **macOS (`widgets/macos/`)**: Native SwiftUI **WidgetKit** extension (Small, Medium, and Large Desktop & Notification Center widgets with interactive refresh) + lightweight **Menu Bar** app (`Agent Gauge.app`, Keychain token storage). Run `gauge widget` on macOS (requires Xcode + `xcodegen`), then right-click your Desktop → **Edit Widgets** → **Agent Gauge**.
- **Windows (`widgets/windows/`)**: Native .NET 9 WPF borderless floating desktop widget (Compact / Medium / Expanded sizes, drag-to-place, always-on-top, Start with Windows, DPAPI-encrypted token storage) + **System Tray** menu + Windows 11 Widgets Board **Adaptive Card v1.5** generator (`AgentGauge.Core`). Run `gauge widget` on Windows (requires .NET 9 SDK).

## Security & privacy

- **Owner-only access:** Browser login uses PBKDF2-SHA256 + `HttpOnly; Secure; SameSite=Lax` session cookies hashed in D1, CSRF origin checks, and IP login rate limiting.
- **Scoped revocable tokens** (managed in the dashboard's **Access** panel):
  - `sync` — write-only `POST /api/sync`
  - `limits:read` — read-only `GET /api/limits` (for agents)
  - `usage:read` — read-only `GET /api/limits` + `GET /api/dashboard`
- **No raw prompts, paths, or secrets uploaded:** Only pre-aggregated JSON summaries leave your machine; both the sync client and Worker reject payloads matching secret patterns (`HTTP 422`).
- Never commit `cloudflare/wrangler.jsonc`, `cloudflare/.dev.vars`, or `site/wrangler.jsonc` (all gitignored).

## Development & tests

```bash
npm install
npm run check
npm test
```
