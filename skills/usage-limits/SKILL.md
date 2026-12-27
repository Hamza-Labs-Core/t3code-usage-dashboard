---
name: usage-limits
description: Check remaining AI coding provider subscription limits, reset times, and available headroom from your self-hosted T3 Code Usage Dashboard (Cloudflare Worker or local server).
---

# Usage Limits Skill

Use this skill whenever you need to check remaining provider quotas/limits (Claude, Codex, Antigravity, Kimi Code, Z.ai / GLM, OpenCode), see when limits reset, or decide which provider/account currently has headroom.

## Security Rules

- **Never read, print, or commit the saved credential file or Keychain entry.** Always invoke `scripts/usage-limits.mjs` (or set `USAGE_DASHBOARD_URL` and `USAGE_DASHBOARD_TOKEN` in CI/containers).
- **Use least-privilege tokens.** Create a `limits:read` token in your dashboard's **Access** panel (or `usage:read` only if you also want cost/token summaries). Agents must never hold `sync` tokens or the owner passphrase.
- **Never echo tokens into logs, replies, or files.**

## Setup (one-time)

The skill bundles a zero-dependency Node (`>= 22`) client at `scripts/usage-limits.mjs`.

- **Self-hosted Cloudflare dashboard:**
  1. Open your dashboard → **Access** → create a `limits:read` token.
  2. Configure once:
     ```bash
     node scripts/usage-limits.mjs configure --url "https://<your-worker-host>"
     ```
     The token is saved in the macOS Keychain (or `~/.config/usage-dashboard/agent.json` with mode `0600` on Linux).
- **Local dashboard (no token needed):**
  - If unconfigured, the client automatically checks `http://127.0.0.1:4789`, or pass `--url http://127.0.0.1:4789`.
- **Environment variables (CI / headless):**
  - `USAGE_DASHBOARD_URL` — dashboard URL (`https://...` or `http://127.0.0.1:4789`)
  - `USAGE_DASHBOARD_TOKEN` — read-only Bearer token (`ud_lim_...` or `ud_use_...`)

## Commands

Run these from this skill's folder. If you don't know where that is, use the full path `~/.agents/skills/usage-limits/scripts/usage-limits.mjs`.

Pass `--json` to any command for structured JSON output.

- **Check all limits (ordered soonest-reset first, weekly-exhausted at bottom):**
  ```bash
  node scripts/usage-limits.mjs limits
  node scripts/usage-limits.mjs limits --json
  node scripts/usage-limits.mjs limits --provider claude
  node scripts/usage-limits.mjs limits --available
  ```
- **Find the best available provider/account right now (non-exhausted, soonest reset first):**
  ```bash
  node scripts/usage-limits.mjs best --json
  ```
- **Check usage/cost summary (requires `usage:read` scope or local dashboard):**
  ```bash
  node scripts/usage-limits.mjs usage --days 7 --json
  ```
- **Verify connection & token scope (never prints the token):**
  ```bash
  node scripts/usage-limits.mjs whoami
  ```
