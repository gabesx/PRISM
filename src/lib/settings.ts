import { prisma } from "@/lib/db";
import { DEFAULT_INDONESIAN_HOLIDAYS } from "@/lib/performance/dates";
import { decryptSecret, encryptSecret } from "@/lib/secretBox";

// PRD §11 — externally configurable values surfaced in the Settings UI.
// Stored as JSON in the `settings` table. The API tokens in
// SECRET_SETTING_KEYS are encrypted at rest (see secretBox.ts); ops flags
// (ALLOW_WEB_MIGRATE) remain env-only.
export const SETTING_DEFAULTS: Record<string, unknown> = {
  "performance.use_jira_table_history": true,
  "performance.use_jira_live_jql": false,
  "performance.use_jira_changelog_in_progress_duration": false,
  // Status changes (for In Progress time) are stored from the changelog of each issue the Jira sync returns. Set to false to stop that.
  "performance.status_history_capture": true,
  // Off. When true the hourly cron also reads the changelog of OLD issues that have none stored (newest first, a few minutes per run).
  "performance.status_history_catchup": false,
  "performance.auto_sync_interval_minutes": 1440, // 0 = disabled; see syncSchedule.ts — a gate finer than the cron trigger cannot be delivered
  // Jira sync schedule (replaces auto_sync_interval_minutes as of the
  // schedule UI — that key stays in settings for any already-stored value,
  // but nothing reads it anymore; see JiraSyncScheduleCard.tsx for the
  // one-time hint that surfaces a customized old value to the admin).
  "performance.auto_sync_enabled": true,
  "performance.auto_sync_frequency": "daily", // "daily" | "weekly" | "monthly" | "custom"
  "performance.auto_sync_weekdays": [1, 2, 3, 4, 5], // 1=Mon..7=Sun (ISO), used when frequency="weekly"
  "performance.auto_sync_custom_days": 3, // used when frequency="custom"
  "performance.auto_sync_hour": 8, // 0-23 WIB
  "performance.history_retention_days": 30, // 0 = keep every snapshot forever
  "performance.full_access_pool": "squad", // squad | all
  // Off by default and never switched on for you: with pool "squad" and NO roster members at all, accounts that have no
  // visibility scope see nobody (admins excepted) until a roster exists or an admin turns this on to say "everyone sees everyone".
  "performance.unrestricted_when_roster_empty": false,
  "performance.qa_division_names": ["QA", "TE"],
  "performance.test_engineer_roles": ["TEST_ENGINEER", "Test Engineer", "test engineer", "test-engineer"],
  // Classification (PRD §6.4–§6.5, §6.8, §6.11) — empty lists fall back to defaults
  "performance.excluded_status_patterns": ["cancel", "reject", "drop", "declin"],
  // 10049 is "Waiting for deployment". Jira reports its category as
  // indeterminate, so the ref-id rung deliberately outranks the category for
  // it. That is Allofresh policy, not a misconfiguration: work waiting on a
  // deploy is delivered as far as the engineer is concerned (confirmed
  // 2026-08-17). Code audits keep flagging this as a bug — it is intended, and
  // the lever is this setting, not classifyStatus.
  "performance.done_status_reference_ids": ["10049", "10041", "10231", "10058"],
  "performance.done_status_name_patterns": ["done", "closed"],
  "performance.done_status_category_keys": ["done"],
  "performance.done_status_category_names": ["Done", "Complete"],
  "performance.in_progress_status_name_patterns": ["progress"],
  "performance.in_progress_status_category_keys": ["indeterminate"],
  "performance.in_progress_status_category_names": ["In Progress"],
  "performance.exclude_time_in_status_reference_ids": [],
  "performance.defect_issue_type_names": ["Defect", "Defect Sub-task", "Defect Task"],
  "performance.bug_issue_type_names": ["Bug"],
  // Jira issue classification (shared by every analytical module). Defect/bug, test and container types are the lists above and the project status digest
  // lists; these three cover identities that had no setting. Nothing reads them for a live metric yet (see docs/classification.md). Project policies are stored
  // under the internal key performance.jira_classification.project_policies, deliberately NOT registered here so only the validated policy endpoint writes it.
  "performance.jira_classification.work_item_types": ["Story", "Task", "Sub-task", "Subtask"],
  "performance.jira_classification.other_types": [],
  "performance.jira_classification.requirement_default_types": ["Story"],
  "performance.qa_ritual.match.prep": "Test data preparation",
  "performance.qa_ritual.match.scenario": "Test Scenario creation",
  "performance.qa_ritual.match.exec_positive": "[Test Execution][Positive Scenario]",
  "performance.qa_ritual.match.exec_negative": "[Test Execution][Negative Scenario]",
  "performance.qa_ritual.match.exec_exploratory": "[Test Execution][Exploratory Scenario]",
  "performance.qa_ritual.match.review": "[Review] Result Test Doc QA",
  "performance.qa_ritual.hidden_projects": [],
  "performance.tracker_excluded_fields": [],
  "performance.kpi_green_min_ratio": 0.9,
  "performance.kpi_yellow_min_ratio": 0.7,
  // Phase 3 — per-squad bug budget for the Leaderboard quality bars
  "performance.bug_budget_per_squad": 5,
  // People · Bug & Defects — labels that classify a bug/defect as AC / non-AC.
  "performance.ac_related_labels": ["ac-related"],
  "performance.non_ac_related_labels": ["non-ac-related"],
  "performance.utilization_under_max_ratio": 0.8,
  "performance.utilization_over_min_ratio": 1.1,
  // Attention strip — carry-over share at or above which a person is flagged.
  "performance.high_carry_over_min_rate": 0.5,
  // Attention strip — these roles (exact, case-insensitive) never appear in
  // it regardless of KPI/utilization/carry-over: PMs and EMs aren't tracked
  // against IC throughput, so nagging them to "talk to" is a false positive.
  "performance.attention_excluded_roles": ["PM", "EM"],
  // Issue types that don't count toward "in progress" WIP anywhere on Team
  // Performance/Workload (WIP column, "Needs a conversation", the WIP matrix
  // and charts, the Gantt's "In progress" cards) — e.g. a Story that sits "In
  // Progress" as a container while its subtasks are the real parallel work.
  // Empty = nothing excluded (unchanged behavior). Does not affect
  // total/completed/backlog accounting, only the WIP signal itself.
  "performance.wip_excluded_issue_types": [],
  // Expected-SP capacity per full working week; pro-rated by working days.
  "performance.expected_sp_per_week": 50,
  "performance.list_per_page": 20,
  "performance.user_issues_per_page": 100,
  "performance.use_indonesian_holidays": true,
  "performance.indonesian_holidays": DEFAULT_INDONESIAN_HOLIDAYS,
  "performance.estimation_dominance_order": ["ON_TIME", "UNDER_ESTIMATE", "OVER_ESTIMATE"],
  "performance.show_kpi_status": true,
  "performance.show_completion_badge": true,
  "performance.show_attention_summary": true,
  "performance.cache_minutes_team": 240,
  "performance.cache_minutes_user_detail": 240,
  "performance.cache_minutes_filter_options": 60,
  // GitHub roster-mapping page (Settings → GitHub roster): admin-only, but
  // was rebuilding the full org-member crawl + commit-identity scan from
  // scratch on every page view with no caching at all.
  "performance.cache_minutes_github_roster": 10,
  // Feature toggle (Settings → General → Features): ids from lib/features.ts hidden from the menus and pages.
  "features.hidden": [],
  "jira.url": "",
  "jira.username": "",
  "jira.api_token": "",
  "jira.org_id": "", // Atlassian organization ID (admin.atlassian.com/o/{org-id}/...)
  "jira.enabled": false,
  "confluence.enabled": false,
  // Jira custom-field IDs (PRD §11) — instance-specific
  "jira.field_story_points": "customfield_10029",
  "jira.field_story_point_estimate": "customfield_10016",
  "jira.field_sprint": "customfield_10020",
  // Phase 3A. Off unless an administrator turns it on: keeps Jira sprint/version metadata (ids, dates, versions) in separate tables.
  // While off the sync asks for nothing extra, makes no extra request and writes nothing new.
  "jira.capture_sprint_metadata": false,
  // Phase 4. Each switch is OFF until an administrator turns it on: while off, the page says it is switched off and its API answers 404.
  // No capacity, workload-distribution, forecast or risk data is read or written for a viewer while its switch is off.
  "planning.capacity_enabled": false,
  "planning.forecast_enabled": false,
  "planning.risks_enabled": false,
  // Phase 5. OFF until an administrator turns them on. While off, pages say so, APIs answer 404 and no delivery data is read, fetched or written.
  // PRISM (GitHub integration). OFF until an administrator turns it on: while off, pages say so, APIs and the webhook answer 404 and nothing is
  // fetched. The account is the one GitHub organisation/user whose App installation is trusted. The App id, key and webhook secret are env-only.
  "prism.enabled": false,
  "prism.github.account_login": "",
  "prism.sync_enabled": false, // pull request synchronisation; also needs the Phase B read permissions on the installation
  "delivery.metrics_enabled": false,
  "delivery.reliability_enabled": false,
  "delivery.ingestion_enabled": false,
  // Which deployment environment names count as production. Empty = every environment is Unknown (never assumed).
  "delivery.environments.config": { production: [], nonProduction: [] },
  // Phase 6. OFF until an administrator turns them on. While off, pages say so, APIs answer 404 and no quality data is read, derived or written.
  "quality.metrics_enabled": false,
  "quality.release_enabled": false,
  "quality.ingestion_enabled": false,
  // Test Execution semantics (Jira evidence only). OFF: a Done execution with no recorded resolution is Unknown. ON: it counts as COMPLETED ACTIVITY ("executed"),
  // for Test Execution issue types only, unless explicit negative evidence exists. It never means passed, failed, or that a test case is covered.
  "quality.execution_done_counts_as_executed": false,
  // Resolution names that are explicit negative evidence. An execution that ever carried one of these is never promoted by the setting above.
  "quality.execution_negative_resolutions": ["Issue Still Found"],
  "jira.field_tester": "customfield_10042",
  "jira.field_owner": "customfield_10048",
  "jira.field_engineer": "customfield_10265",
  "jira.field_severity": "customfield_10069",
  "jira.field_actual_start": "customfield_10008",
  "jira.field_actual_end": "customfield_10009",
  "jira.field_service": "", // service/feature custom field (empty = none)
  "jira.field_epic_link": "customfield_10014", // company-managed Epic Link
  // Settings → Atlassian's "Sync from Jira" custom-JQL admin tool — remembers
  // the last saved {jql, batchSize, maxIssues} so it reloads as the default
  // next time the tool is opened. null = nothing saved yet.
  "performance.jira.custom_jql_config": null,
  // Source control integration (admin-managed PATs)
  "github.enabled": false,
  "github.org": "",
  "github.api_url": "https://api.github.com",
  "github.api_token": "",
  "github.auth_mode": "pat", // pat | oauth
  "github.oauth_access_token": "",
  "github.oauth_scope": "",
  "github.oauth_connected_account": "",
  // PRISM GitHub Docs: the PRISM GitHub App's OAuth client (per-person "Connect GitHub"). Saved from Settings > GitHub; the secret is encrypted at rest.
  // Deliberately NOT github.* keys: these are not the Delivery token/OAuth App and PRISM code never touches those.
  "prism.docs.client_id": "",
  "prism.docs.client_secret": "",
  "prism.docs.user_link_enabled": false,
  "scm.collect_prs": true,
  "scm.collect_commits": true,
  "scm.collect_issues": true,
  "scm.collect_comments": true,
  "scm.match_by_email": true,
  "scm.last_sync_at": "",
  "scm.auto_sync_frequency": "off", // off | weekly | monthly — cron auto-fetch cadence
  "scm.stale_pr_days": 3, // PRs open at least this many days show in the Stale PRs panel
  // Weekly leadership digest — Google Chat room. Off until an admin pastes a
  // space incoming-webhook URL and flips enabled. Weekday 1=Mon … 7=Sun,
  // hour 0–23, both Asia/Jakarta. Default 08:00 Monday matches Hobby cron
  // (`0 1 * * *` UTC). last_sent_week is cron-owned and is not a default here
  // so Settings save cannot clobber it.
  "performance.digest.enabled": false,
  "performance.digest.weekday": 1,
  "performance.digest.hour": 8,
  "performance.digest.webhook_url": "",
  // Card-content density — how many project lines/names show before the rest
  // collapse into a count. Content choices, unlike the Chat post-gap or JQL
  // link cap below, which are implementation constraints, not policy.
  "performance.digest.project_cap": 8,
  "performance.digest.project_name_cap": 5,
  // Project Status digest — epic-level, per project, Monday→Monday. Shares the
  // webhook above; its own enable + cadence so it can run apart from the KPI one.
  // last_send / last_sent_period are cron/button-owned and deliberately absent.
  "performance.digest.project.enabled": false,
  // weekly = the Monday→Monday week that closed; daily = yesterday.
  "performance.digest.project.cadence": "weekly",
  "performance.digest.project.weekday": 1,
  "performance.digest.project.hour": 8,
  "performance.digest.project.epics_per_project": 5,
  // Issues named inside one card's stuck / awaiting-test lists before the
  // rest collapse into a count.
  "performance.digest.project.detail_cap": 5,
  // Project allowlist for the status digest. Empty = every project with
  // activity, so a newly created Jira project is reported without being
  // remembered here. Non-empty = only these project keys.
  "performance.digest.project.include_projects": [],
  // Workflow vocabulary for the status buckets — these are Jira status names as
  // they appear on this instance, not categories.
  "performance.digest.project.status_in_progress": ["In Progress", "On Progress", "In review"],
  "performance.digest.project.status_testing": ["Waiting for test"],
  "performance.digest.project.status_acceptance": ["Waiting for acceptance"],
  "performance.digest.project.status_shipped": ["Done", "Waiting for deployment", "Waiting for release"],
  "performance.digest.project.status_todo": [
    "To Do", "Committed/To do", "Selected for Development", "Requested", "Approval", "BACKLOG",
  ],
  "performance.digest.project.status_dropped": ["Canceled", "Cancelled/Dropped", "Dropped", "Declined"],
  "performance.digest.project.test_issue_types": ["Test Execution", "Sub Test Execution", "Test"],
  // Containers, not work: an epic stays "In Progress" while its children live,
  // so counting it as stuck buries the tasks that actually are.
  "performance.digest.project.container_issue_types": ["Epic", "Release Tracker", "Test Plan", "Test Set"],
  // Types dropped from the digest altogether. Empty = report everything.
  "performance.digest.project.exclude_issue_types": [],
  // Stuck rule. The hours threshold needs Jira changelog durations; until those
  // are synced the digest falls back to calendar days in progress.
  "performance.digest.project.stuck_in_progress_hours": 5,
  "performance.digest.project.stale_in_progress_days": 5,
  "performance.digest.project.lookback_days": 14,
};

/** Keys never returned to clients; write-only via the settings API. */
export const SECRET_SETTING_KEYS = [
  "jira.api_token",
  "github.api_token",
  "github.oauth_access_token",
  "prism.docs.client_secret",
  "performance.digest.webhook_url",
  // The TCMS personal API token (Settings -> Test Case Management Integration). Like the auth secret below it is not in SETTING_DEFAULTS, so the
  // generic settings API can neither read nor write it; only the TCMS settings module and its own route touch it.
  "tcms.api_token",
  // Not in SETTING_DEFAULTS on purpose: the auth/branding/registration/session/legal keys live in
  // lib/config/authConfig.ts, so the generic settings API can neither read nor write them. Listing the
  // secret here is what makes setSetting encrypt it and loadSettings decrypt it.
  "auth.google.client_secret",
];

const CACHE_VERSION_KEY = "performance.cache_version";

// Short-lived in-process snapshot of the settings table. A single request
// reads settings several times (config, Jira creds, cache version), each a
// DB round-trip; settings change rarely, so serve them from memory for a few
// seconds. Writes invalidate the local copy immediately; other instances
// converge within the TTL.
const SETTINGS_TTL_MS = 15_000;
const shared = globalThis as unknown as { settingsSnapshot?: { at: number; data: Record<string, unknown> } | null };

async function loadSettings(): Promise<Record<string, unknown>> {
  const snapshot = shared.settingsSnapshot;
  if (snapshot && Date.now() - snapshot.at < SETTINGS_TTL_MS) {
    return snapshot.data;
  }
  const rows = await prisma.setting.findMany();
  const out: Record<string, unknown> = { ...SETTING_DEFAULTS };
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.value);
      // Decrypt secrets on the way out so every consumer (getJiraCreds, the
      // GitHub client) keeps reading plain strings and never has to
      // know values are encrypted at rest. Rows written before encryption are
      // returned unchanged — decryptSecret passes through unmarked values.
      if (SECRET_SETTING_KEYS.includes(row.key) && typeof parsed === "string") {
        try {
          out[row.key] = decryptSecret(parsed);
        } catch (error) {
          // A wrong or missing key must not hand a corrupt token to Jira —
          // degrade to "not configured", which reads as a disabled integration.
          // warn, not error: this is a handled, recovered-from condition (the
          // operator just needs to re-enter the token), not an app failure —
          // console.error gets forwarded to Next's dev overlay as if it were.
          // Only the key name is logged: the error text says how decryption failed, which is nobody's business but the operator's.
          void error;
          console.warn(`[settings] could not decrypt ${row.key} — treating as not configured`);
          out[row.key] = "";
        }
      } else {
        out[row.key] = parsed;
      }
    } catch {
      // keep default for corrupt value
    }
  }
  shared.settingsSnapshot = { at: Date.now(), data: out };
  return out;
}

export function invalidateSettingsSnapshot(): void {
  shared.settingsSnapshot = null;
}

export async function getSetting<T = unknown>(key: string): Promise<T> {
  return (await loadSettings())[key] as T;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  // Secrets are encrypted before they are serialized, so the ciphertext is what
  // lands in the `value` column. Everything else stores plain JSON.
  const toStore =
    SECRET_SETTING_KEYS.includes(key) && typeof value === "string" && value !== ""
      ? encryptSecret(value)
      : value;
  const encoded = JSON.stringify(toStore);
  await prisma.setting.upsert({
    where: { key },
    update: { value: encoded },
    create: { key, value: encoded },
  });
  invalidateSettingsSnapshot();
}

export async function getAllSettings(): Promise<Record<string, unknown>> {
  // shallow copy — callers mutate the result (e.g. token redaction)
  return { ...(await loadSettings()) };
}

export async function getCacheVersion(): Promise<number> {
  const parsed = Number((await loadSettings())[CACHE_VERSION_KEY]);
  return Number.isFinite(parsed) ? parsed : 1;
}

// PRD §9 — invalidation = bump the global version, never enumerate keys.
export async function bumpCacheVersion(): Promise<number> {
  const next = (await getCacheVersion()) + 1;
  await setSetting(CACHE_VERSION_KEY, next);
  return next;
}
