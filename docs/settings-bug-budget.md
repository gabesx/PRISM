# Settings: Bug Budget (ported from Momus)

`/settings` > **Atlassian** tab > **Bug budget**, with the two sections Momus has under Settings > Atlassian > Bug Budget:
**Project Budget & Mapping** and **Bug Cost Multiplier Settings**. Configuration only: nothing in Performance reads these values yet.

## Source to destination

| Momus | Performance |
|---|---|
| `components/settings/tabs/bug-budget-tab.tsx` | `src/components/BugBudgetSettings.tsx` + `bugBudgetForm.ts` (form logic) |
| `bug_budget_config` table (JSONB key/value) | `settings` rows `performance.bug_budget.{project_budgets,project_mappings,priority_multipliers,severity_multipliers}` (same JSON shapes). No migration. |
| `GET .../bug-budget/config` | `GET /api/settings/bug-budget` |
| `POST .../save-project-settings` | `POST /api/settings/bug-budget/projects` (same payload) |
| `POST .../save-multipliers` | `POST /api/settings/bug-budget/multipliers` (same flat body) |
| `POST .../fetch-projects` | `POST /api/settings/bug-budget/fetch-projects` |
| `domain/budget/cost.ts`, `status.ts`, `constants/defaults.ts` | `src/lib/performance/bugBudget.ts` (formula, defaults, lookups: verbatim) |
| `infra/.../config.ts` (`parseMultipliers`, `saveProjectSettings`) | `bugBudget.ts` (validation) + `bugBudgetStore.ts` (persistence) |
| `access_settings` + CSRF | `manage_settings` + SameSite/JSON/`Sec-Fetch-Site` checks (`src/lib/settingsGuard.ts`) |

## Business rules (identical to Momus unless listed under "Differences")

- Cost = priority weight x severity weight; names compared lower-case; unknown or missing counts as 1.
- Defaults: priority highest 2, high 0.75, medium 0.5, low 0.25, lowest 0.1; severity critical 75, major 50, moderate 5, minor 2.5, low 1.
- Each weight must be a finite number from 0.1 to 1000.
- A Jira project's team name is its mapping, else its own key; a team's budget is an exact match on that name, else 100.
- A Jira key maps to exactly one team name; several keys may share a team name. (Performance has no model in which a project belongs to
  several squads, and Momus does not either.)

## Differences from Momus (approved)

- **Validation of budgets and mappings.** Momus validates nothing server-side (duplicates overwrite silently, blank rows are stored: its live
  configuration contains a `"" -> ""` mapping). Here blank keys/names, duplicates, malformed Jira keys, and non-finite, negative or over-1,000,000
  amounts are rejected with a message per row. Jira keys are stored upper-case. Never-filled rows in the form are dropped, not saved.
- **Warnings, not errors,** for the cases where Momus silently falls back to the default budget: a mapping whose team name has no budget, and a
  budget no mapping uses. (Momus's live data has four of each.)
- **Atomic save.** The two keys of a save and its audit row commit in one transaction (Momus wrote its keys one by one). Every save is audited
  (`performance.bug_budget.projects_saved` / `.multipliers_saved`, with before and after).
- **Cancel and an unsaved-changes guard** (a banner plus a browser prompt on leaving), which Momus does not have.
- **Fetch from Jira** lists Jira's projects (read-only `GET /rest/api/3/project/search`) merged with the projects already synced into
  Performance (Jira's name wins). If Jira is not configured or fails, the synced projects are listed with a warning (Momus fails the request).
- `excluded_projects` (derived on every save in Momus, and read by nothing there) is not ported. `sync_query`, the cron schedule and the Jira
  connection settings are out of scope.

## Storage and where else it shows

The four keys are **not** in `SETTING_DEFAULTS`, so the generic General-settings save cannot write them and its read does not expose them:
the validated endpoints are the only way in. They survive restarts and deploys (plain `settings` rows).

The existing Leaderboard "Bug budget per squad" (`performance.bug_budget_per_squad`, a plain count of Bug issues per squad) is a different
model and is unchanged; its hint now points to this section. No existing code reads the new settings, so no calculation or dashboard changed.

## Not imported

Momus's live values are not copied: the issues table does not hold them, they are re-creatable (Fetch from Jira, plus the defaults), and they
contain inconsistencies (a blank mapping; four mappings whose team name matches no budget, so Momus applies the default 100 to them).
An optional, previewed, admin-run import can be added if wanted.

## Rollout and rollback

No migration. Deploy as usual; the section appears for anyone who can open General settings, empty until used. Rollback = revert the deploy;
saved values stay as inert `settings` rows (delete them with `delete from settings where key like 'performance.bug_budget.%'`
and `where key <> 'performance.bug_budget_per_squad'` to remove them).
