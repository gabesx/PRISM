# Modern Web Guidance: Installation Report

Updated 2026-12-07 (second pass). The original pre-install report is preserved in `baseline-2026-12-07/`.

## Status: INSTALLED, ENABLED, AND USABLE

| Item | Verified value |
|---|---|
| Plugin | `modern-web-guidance@googlechrome` |
| Version | 1.0.3 |
| Source marketplace | `googlechrome`, GitHub `GoogleChrome/modern-web-guidance` |
| Commit | `9eb7c2884b645e85d6da1731fcaa96f5146f01a6` (2026-11-30) |
| Scope | user (`~/.claude/settings.json`); no project file was changed |
| Install path | `~/.claude/plugins/cache/googlechrome/modern-web-guidance/1.0.3/` |
| Licence | Apache-2.0 |
| Components | 2 skills: `modern-web-guidance`, `chrome-extensions`. No agents, hooks, MCP or LSP servers. About 700 tokens always-on. |

## How it was installed

1. `/plugin marketplace add GoogleChrome/modern-web-guidance` (run by you) registered the marketplace.
2. `/plugin install modern-web-guidance@googlechrome` (run by you) printed `(no content)` and wrote nothing. I did not determine why.
3. `claude plugin install modern-web-guidance@googlechrome --scope user` (the official CLI, run by me with your authorisation) succeeded.

## Verification (each item checked directly, not from the reload summary)

| Check | Result |
|---|---|
| Marketplace registered | Yes: `known_marketplaces.json`, `settings.json` `extraKnownMarketplaces`, and `claude plugin marketplace list` |
| Installed | Yes: `~/.claude/plugins/installed_plugins.json` records version, path and commit |
| Enabled | Yes: `enabledPlugins["modern-web-guidance@googlechrome"] = true`; `claude plugin list` shows "enabled" |
| Manifest valid | Yes: `claude plugin validate` passed |
| Skill loaded in the agent | Yes, after a reload: the skill list now includes `modern-web-guidance:modern-web-guidance` and the Skill tool launched it. Before the reload it returned "Unknown skill". |
| Guidance searchable and retrievable | Yes: `search` and `retrieve` returned real guides. 69 of 71 guide IDs I requested were retrieved (see 02, "Guidance coverage"). |
| Conflict with project instructions | None. `AGENTS.md` and `CLAUDE.md` are unchanged and only carry the Next.js 16 notes. |
| Application code | Unchanged. `git status` shows only `docs/modern-web-guidance/`. |

## Files and settings changed

- `~/.claude/settings.json`: added `"modern-web-guidance@googlechrome": true` to `enabledPlugins`. Other plugins were not touched.
- `~/.claude/plugins/installed_plugins.json` and `~/.claude/plugins/cache/googlechrome/...`: created by the installer.
- `~/.claude/plugins/marketplaces/googlechrome/`: created by the marketplace add.
- Project: only the new `docs/modern-web-guidance/` folder (this report set and `baseline-2026-12-07/`).

## How the guidance was used

I used the skill's documented path: `npx -y modern-web-guidance@latest search`/`retrieve`. For efficiency I retrieved guides in bulk and read the relevant parts. I listed guide file names and counts from the plugin cache; I did not read raw guide `.md` files from disk, because the skill says not to.

## Gating and privacy notes

- **Volatile-feature gate.** `restrict-outbound-connections` is gated as a volatile feature (single-engine, recently shipped). I did not run `set-allow-volatile-features` and did not create `.mwgrc`. That guide is listed as not assessed. No `.mwgrc` exists in the project.
- **Telemetry.** The CLI sends anonymous usage data, including the agent-generated search queries. Every CLI call in this assessment ran with `DISABLE_TELEMETRY=1` set inline. Nothing was written to a shell profile. If you want it permanent, set `DISABLE_TELEMETRY=1` in your shell profile, and consider allowlisting `npx -y modern-web-guidance@latest *` rather than bare `npx *`.
- **Auto-update.** The README asks you to enable AutoUpdate for the marketplace in the `/plugin` menu. I did not change that setting. Guide content can therefore change between runs; re-check findings against the then-current guides.

## Compatibility notes

- The guides are written for vanilla HTML/CSS/JS. The skill's own guidance says to adapt them to the framework. In Next.js 16, headers and nonces go through `proxy.ts` (see SEC-01), not Express-style middleware.
- The skill suggests documenting a browser-support policy in `AGENTS.md` (for example "Allow Newly Available features"). I recommend you decide one; I did not edit `AGENTS.md`.
