> **HISTORICAL BASELINE (2026-12-07), superseded.** Written before the plugin was installed, without guide IDs. Kept unchanged for comparison; the current documents are one level up. Known errors in this baseline are listed in `../02-project-assessment.md` (section "Corrections to the baseline").

# Modern Web Guidance: Installation Report

Date: 2026-12-07. Source: https://github.com/GoogleChrome/modern-web-guidance (README read from `main`, 673 lines).

## Status: NOT YET INSTALLED (waiting for your decision)

The only install path that suits Claude Code is the `/plugin` slash command, which I cannot run from a tool call. The other path, `npx modern-web-guidance@latest install`, is an interactive wizard. The README does not say which files it writes, so I did not run it blind.

## What it is

A CLI plus a skill set. The agent runs `search "<query>"`, then `retrieve <guide-id>`, and applies the guide. The matching runs locally and offline, with no API keys. Licence: Apache-2.0. Published CLI version resolved by `npx`: **1.0.3**. The repo has no tagged release, and I did not capture a commit hash.

## Official install options (verified against the live README)

| Option | Commands (verbatim from README) | Touches project files? |
|---|---|---|
| **A. Claude Code plugin (recommended)** | `/plugin marketplace add GoogleChrome/modern-web-guidance`<br>`/plugin install modern-web-guidance@googlechrome`<br>`/plugin` (select the GoogleChrome marketplace, enable AutoUpdate)<br>`/reload-plugins` | No. Plugins are user-level Claude Code state. `CLAUDE.md` and `AGENTS.md` stay as they are. |
| B. npx wizard | `npx modern-web-guidance@latest install` (`--choose` to pick skill packs). Needs Node 22+; the project is on Node 24. | Unknown. The README does not name the paths it writes. |

If you ever installed it from `claude-plugins-official`, the README says to uninstall that copy first. It is stuck at v0.0.194.

## Changes needed to existing files

None for option A. Optional: a root `.mwgrc` file (`allowOriginTrials` / `allowVolatileFeatures`). I recommend leaving it out, because the defaults exclude unstable APIs.

## Privacy note

The CLI sends anonymous telemetry: install count, agent name, guide IDs retrieved, and the **search queries the agent generates**. Raw prompts are not sent. To opt out, set `DISABLE_TELEMETRY=1` in your shell profile. I did not edit any profile. Every CLI call I made in this assessment used `DISABLE_TELEMETRY=1` inline.

## Verification so far

- `npx modern-web-guidance@latest --help` works. Commands: search, list, retrieve, legacy-scan, set-allow-origin-trials, set-allow-volatile-features, install, uninstall, update.
- `legacy-scan src` ran (read-only, from the npx cache, nothing installed in the repo). Result: 1 opportunity. See `02-project-assessment.md`, finding JS-01.
- Not verifiable until you install: that the skill is visible to the agent, and where the plugin stores its files.

## Compatibility

- `AGENTS.md` / `CLAUDE.md` only carry the Next.js 16 warning and upgrade reminders. The plugin does not conflict with them.
- Caution for later: the guides recommend web-platform features. Next.js 16 docs in `node_modules/next/dist/docs/` still win for framework questions.
