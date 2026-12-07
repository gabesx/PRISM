"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { DigestHealth } from "@/lib/performance/digestSendHistory";
import JiraSyncScheduleCard from "./JiraSyncScheduleCard";
import {
  SETTINGS_CHECKBOX_CLASS,
  SETTINGS_HINT_CLASS,
  SETTINGS_INPUT_CLASS,
  SettingsCheckboxCard,
  SettingsSaveBar,
  SettingsSectionCard,
  SettingsStatusBadge,
  SettingsTabs,
} from "./settings/ui";
import JiraClassificationPanel from "./settings/JiraClassificationPanel";
import { FEATURES, FEATURE_GROUPS, HIDDEN_FEATURES_SETTING_KEY, sanitizeHidden } from "@/lib/features";

type Props = {
  settings: Record<string, unknown>;
  readOnly: boolean;
  secretsSaved: Record<string, boolean>;
  /** Masked previews for saved secrets (e.g. Chat webhook space id). */
  secretsHints?: Record<string, string>;
  // Jira sync & backfill card, its history, and the custom-JQL sync tool +
  // its own history — tools, not fields, so the page owns them. Shown on the
  // Atlassian tab only, since they act on the Jira connection above them.
  // Kept as separate single-element props (never bundled into one array/div
  // before crossing the Server->Client boundary) — bundling them caused a
  // spurious "each child needs a unique key" warning in this Next/React
  // version; every other tool slot below already follows this one-prop-per-
  // element pattern without issue.
  atlassianBackfill?: ReactNode;
  atlassianJiraSyncHistory?: ReactNode;
  atlassianCustomJqlSync?: ReactNode;
  atlassianCustomJqlSyncHistory?: ReactNode;
  // GitHub sync history (and any other SCM tools) — shown on the GitHub tab.
  githubTools?: ReactNode;
  /** Read-only GitHub Docs setup status, shown on the GitHub tab above the sync tools. */
  githubDocsStatus?: ReactNode;
  /** Bug Budget settings (cost-weighted team budgets); rendered at the end of the Atlassian tab, like Momus. */
  atlassianBugBudget?: ReactNode;
  /** Send-history panels for each digest — shown under their own group. */
  kpiDigestHistory?: ReactNode;
  projectDigestHistory?: ReactNode;
  /** Scheduled-send health for the failure/staleness banners. */
  kpiDigestHealth?: DigestHealth;
  projectDigestHealth?: DigestHealth;
  /** Most recent send, from history — seeds the "last send" panel on load. */
  initialKpiLog?: DigestSendLog | null;
  initialProjectDigestLog?: DigestSendLog | null;
  /** Jira projects offered by the project-status digest picker, busiest first. */
  projectOptions?: { key: string; name: string; issues: number }[];
  /** Jira issue types offered by the type pickers, busiest first. */
  issueTypeOptions?: { key: string; name: string; issues: number }[];
};

// Last digest attempt, written by the send itself (cron or the test button).
// Not a form field — it is reported, never edited.
type DigestSendLog = {
  at: string;
  ok: boolean;
  trigger: "manual" | "cron";
  message: string;
  status?: number;
  week?: string;
  skipped?: boolean;
};

function readLog(raw: unknown): DigestSendLog | null {
  if (!raw || typeof raw !== "object") return null;
  const log = raw as DigestSendLog;
  return typeof log.at === "string" && typeof log.ok === "boolean" ? log : null;
}

function sentWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function CheckboxPicker({
  selected,
  options,
  disabled,
  emptyMeans,
  noun,
  onChange,
}: {
  selected: string[];
  options: { key: string; name: string; issues: number }[];
  disabled: boolean;
  /** What ticking nothing means, e.g. "All projects". */
  emptyMeans: string;
  noun: string;
  onChange: (next: string[]) => void;
}) {
  // Keys saved but no longer in the active list (renamed or archived project)
  // still need a box, or saving would silently drop them.
  const known = new Set(options.map((o) => o.key));
  const extra = selected
    .filter((k) => !known.has(k))
    .map((k) => ({ key: k, name: "not in recent activity", issues: 0 }));
  const all = [...options, ...extra];
  const toggle = (key: string) =>
    onChange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);

  if (all.length === 0) {
    return <p className="text-sm text-slate-500">No Jira {noun} synced yet.</p>;
  }

  return (
    <div>
      <div className="mb-2 flex items-center gap-3 text-xs">
        <span className={selected.length === 0 ? "text-amber-600" : "text-slate-500"}>
          {selected.length === 0
            ? `${emptyMeans} (nothing ticked)`
            : `${selected.length} of ${all.length} ${noun} ticked`}
        </span>
        <button
          type="button"
          disabled={disabled || selected.length === 0}
          onClick={() => onChange([])}
          className="rounded border border-slate-300 px-2 py-0.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
        >
          Clear
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange(all.map((o) => o.key))}
          className="rounded border border-slate-300 px-2 py-0.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
        >
          Select all
        </button>
      </div>
      <div className="grid gap-x-4 gap-y-1.5 rounded-lg border border-slate-200 p-3 sm:grid-cols-3 max-h-64 overflow-y-auto">
        {all.map((o) => (
          <label key={o.key} className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              disabled={disabled}
              checked={selected.includes(o.key)}
              onChange={() => toggle(o.key)}
              className={SETTINGS_CHECKBOX_CLASS}
            />
            <span className="font-medium">{o.key}</span>
            <span className="text-xs text-slate-500 truncate">
              {o.issues > 0 ? `${o.issues}` : o.name}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

function SendPanel({
  label,
  note,
  busy,
  log,
  onSend,
}: {
  label: string;
  note: string;
  busy: boolean;
  log: DigestSendLog | null;
  onSend: () => void;
}) {
  return (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={onSend}
          disabled={busy}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          {busy ? "Sending…" : label}
        </button>
        <span className="text-xs text-slate-500">{note}</span>
      </div>
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Last send</div>
        {log ? (
          <p
            className={`text-sm mt-1 ${
              log.skipped ? "text-amber-700" : log.ok ? "text-emerald-700" : "text-red-600"
            }`}
          >
            {log.skipped ? "⏸ Skipped" : log.ok ? "✓ Sent" : "✕ Failed"} {sentWhen(log.at)} WIB ·{" "}
            {log.trigger}
            {log.week ? ` · ${log.week}` : ""} — {log.message}
          </p>
        ) : (
          <p className="text-sm text-slate-500 mt-1">No digest has been sent yet from this deployment.</p>
        )}
      </div>
    </div>
  );
}

// Four tabs, one shared form. Connection credentials (Atlassian, GitHub) are
// what people came here to change; keeping them mixed with scoring policy made
// the page a wall. Values live in one state object, so the Save button below
// still posts every setting regardless of which tab is open.
const TABS = ["General", "GitHub", "Atlassian", "Report", "Features"] as const;
type Tab = (typeof TABS)[number];

const TAB_HINT: Record<Tab, string> = {
  General: "Where the data comes from, who counts as QA, and how much is cached.",
  GitHub: "Source-control connection and what activity is collected.",
  Atlassian: "Jira/Confluence connection plus the field and status vocabulary of your instance.",
  Report: "Thresholds, working days, and what the Performance pages and the weekly digest show.",
  Features: "Turn menus and pages on or off. Turning one off only hides it; nothing is deleted, so it can come back.",
};

const GROUP_ICON = (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <ellipse cx="12" cy="5" rx="8" ry="3" />
    <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
  </svg>
);

/** Optional metadata badge shown at the right of a card header. */
const GROUP_BADGES: Record<string, string> = {
  "Data source": "Jira Integration",
  "Jira connection": "Atlassian",
  "Source control integration": "GitHub",
};

// Field groups rendered in the settings form. Keys match `settings` table keys.
const GROUPS: {
  title: string;
  tab: Tab;
  fields: {
    key: string;
    label: string;
    type:
      | "boolean" | "number" | "text" | "list" | "multiline-list" | "select" | "secret"
      | "picker";
    /** Where a `picker` field gets its boxes. */
    options_from?: "projects" | "issueTypes";
    options?: string[];
    optionLabels?: Record<string, string>;
    hint?: string;
    secretKeepHint?: string;
    secretPasteHint?: string;
    /** Hide the field when another setting makes it meaningless. */
    showIf?: (values: Record<string, unknown>) => boolean;
  }[];
}[] = [
  {
    title: "Data source",
    tab: "General",
    fields: [
      { key: "performance.use_jira_table_history", label: "Read from Jira history snapshots", type: "boolean" },
      { key: "performance.use_jira_live_jql", label: "Query Jira live via JQL", type: "boolean" },
      { key: "performance.use_jira_changelog_in_progress_duration", label: "Use Jira changelog for in-progress duration", type: "boolean" },
      { key: "performance.history_retention_days", label: "History retention (days, 0 = keep all)", type: "number", hint: "Superseded snapshots older than this are pruned after each sync; the latest per issue is always kept." },
    ],
  },
  {
    title: "Capacity & planning (Phase 4)",
    tab: "Atlassian",
    fields: [
      { key: "planning.capacity_enabled", label: "Capacity planning and workload distribution", type: "boolean", hint: "Off by default. Shows Capacity and the Workload Distribution tab. Nothing is read or written for planning while off; turning it off hides them and keeps all stored records." },
      { key: "planning.forecast_enabled", label: "Capacity forecasting and what-if scenarios", type: "boolean", hint: "Off by default. Forecasts are calculated on request from past sprints and recorded capacity; scenarios change no planning record." },
      { key: "planning.risks_enabled", label: "Bottleneck and risk intelligence", type: "boolean", hint: "Off by default. Individual risk rules are separately OFF until switched on in the Risks page, and nothing is sent to email, Slack or Chat." },
    ],
  },
  {
    title: "Engineering delivery intelligence (Phase 5)",
    tab: "Atlassian",
    fields: [
      { key: "delivery.metrics_enabled", label: "Delivery metrics (overview, DORA, PR & review flow, CI/CD health)", type: "boolean", hint: "Off by default. Metrics are calculated on request from stored delivery data; they never rank people and show Unknown when evidence is missing." },
      { key: "delivery.reliability_enabled", label: "Delivery reliability and flow risks", type: "boolean", hint: "Off by default. Individual delivery risk rules are separately OFF until switched on, and nothing is sent anywhere." },
      { key: "delivery.ingestion_enabled", label: "Allow manual delivery data ingestion", type: "boolean", hint: "Off by default. Lets an administrator start a bounded GitHub fetch from Delivery sources. Nothing runs on a schedule." },
    ],
  },
  {
    title: "Quality engineering intelligence (Phase 6)",
    tab: "Atlassian",
    fields: [
      { key: "quality.metrics_enabled", label: "Quality metrics (overview, test coverage, defect intelligence)", type: "boolean", hint: "Off by default. Calculated on request from Jira data and Test Completion Reports; Unknown whenever evidence is missing; nothing ranks people." },
      { key: "quality.release_enabled", label: "Release quality and quality risks", type: "boolean", hint: "Off by default. Advisory only: it never approves or rejects a release. Individual quality risk rules are separately OFF." },
      { key: "quality.execution_done_counts_as_executed", label: "Count a Done Test Execution with no resolution as completed activity", type: "boolean", hint: "Off by default. Jira execution ACTIVITY only: it never means Passed or Failed and never creates test-case coverage. Cancellation and negative resolutions take precedence. Applies the next time evidence is materialised." },
      { key: "quality.execution_negative_resolutions", label: "Resolution names that are negative evidence", type: "list", hint: "An execution that ever carried one of these stays Unknown even when the setting above is on. Default: Issue Still Found." },
      { key: "quality.ingestion_enabled", label: "Allow manual quality evidence materialisation", type: "boolean", hint: "Off by default. Lets an administrator derive test evidence from data already in the app, in bounded runs. Nothing runs on a schedule." },
    ],
  },
  {
    title: "Jira connection",
    tab: "Atlassian",
    fields: [
      { key: "jira.enabled", label: "Jira integration enabled", type: "boolean" },
      {
        key: "jira.capture_sprint_metadata",
        label: "Capture sprint & version metadata during sync",
        type: "boolean",
        hint: "Stores sprint and fix-version details alongside synced issues. Off by default; turning it off stops capture on the next sync and keeps data already captured.",
      },
      { key: "jira.url", label: "Atlassian site URL", type: "text", hint: "e.g. https://allofresh.atlassian.net" },
      { key: "jira.username", label: "Atlassian account email", type: "text", hint: "Used for Jira REST API authentication." },
      { key: "jira.api_token", label: "Atlassian API token", type: "secret" },
      { key: "jira.org_id", label: "Atlassian organization ID", type: "text", hint: "From your admin.atlassian.com URL: /o/{org-id}/… — needed for Teams import." },
      {
        key: "confluence.enabled",
        label: "Show Confluence activity on Team Breakdown",
        type: "boolean",
        hint: "Uses the same Atlassian site URL, email, and API token. Counts pages created / last-updated in the selected date range.",
      },
    ],
  },
  {
    title: "Source control integration",
    tab: "GitHub",
    fields: [
      { key: "github.enabled", label: "GitHub integration enabled", type: "boolean" },
      { key: "github.auth_mode", label: "GitHub auth mode", type: "select", options: ["pat", "oauth"] },
      { key: "github.org", label: "GitHub organization", type: "text", hint: "All repositories under this org are synced." },
      { key: "github.api_url", label: "GitHub API URL", type: "text", hint: "Default: https://api.github.com" },
      { key: "github.api_token", label: "GitHub personal access token", type: "secret" },
      { key: "github.oauth_connected_account", label: "GitHub OAuth account", type: "text", hint: "Set automatically after OAuth connect." },
      { key: "scm.collect_prs", label: "Collect pull/merge requests", type: "boolean" },
      { key: "scm.collect_commits", label: "Collect commits", type: "boolean" },
      { key: "scm.collect_issues", label: "Collect issues", type: "boolean" },
      { key: "scm.collect_comments", label: "Collect comments", type: "boolean" },
      { key: "scm.match_by_email", label: "Match activities by email", type: "boolean" },
      {
        key: "scm.auto_sync_frequency",
        label: "Auto-sync schedule",
        type: "select",
        options: ["off", "weekly", "monthly"],
        hint: "Cron-fetch recent SCM activity automatically. Weekly is serverless-safe; monthly runs a larger window (best on a long-running host).",
      },
      { key: "scm.stale_pr_days", label: "Stale PR threshold (days)", type: "number", hint: "PRs open at least this many days appear in the dashboard's Stale PRs follow-up panel." },
      { key: "scm.last_sync_at", label: "Last source-control sync", type: "text", hint: "Set automatically after successful sync." },
    ],
  },
  {
    title: "GitHub Docs (PRISM GitHub App)",
    tab: "GitHub",
    fields: [
      { key: "prism.docs.client_id", label: "GitHub App client ID", type: "text", hint: "From the PRISM GitHub App's settings page in GitHub (not the OAuth App or token above, which feed Delivery). Used by PRISM > GitHub Docs so each person reads with their own GitHub access." },
      { key: "prism.docs.user_link_enabled", label: "Let people link their own GitHub account (My account > Integrations)", type: "boolean", hint: "Off hides the Integrations tab and refuses new links. People who already linked keep reading and can still disconnect. Turn on once the App is ready (see the status above)." },
      { key: "prism.docs.client_secret", label: "GitHub App client secret", type: "secret", hint: "Generate it on the same App page. Stored encrypted and never shown again; leave blank to keep the saved one." },
    ],
  },
  {
    title: "KPI & awareness digest",
    tab: "Report",
    fields: [
      {
        key: "performance.digest.enabled",
        label: "Send weekly digest to Google Chat",
        type: "boolean",
        hint: "Posts one snapshot into the Google Chat room: who needs attention, throughput vs the same span last week, last sync. Sent on Monday it covers the week that just closed; sent on any other weekday below it covers week-to-date (this week's Monday through yesterday) instead. Off until you save a webhook and turn this on.",
      },
      {
        key: "performance.digest.weekday",
        label: "Send on (Jakarta)",
        type: "select",
        options: ["1", "2", "3", "4", "5", "6", "7"],
        optionLabels: {
          "1": "Monday",
          "2": "Tuesday",
          "3": "Wednesday",
          "4": "Thursday",
          "5": "Friday",
          "6": "Saturday",
          "7": "Sunday",
        },
      },
      {
        key: "performance.digest.hour",
        label: "Hour (0–23, Jakarta)",
        type: "number",
        hint: "The digest posts on the chosen weekday once this hour arrives (the cron container ticks hourly).",
      },
      {
        key: "performance.digest.webhook_url",
        label: "Google Chat incoming webhook",
        type: "secret",
        hint: "From the Chat space: Apps & integrations → Incoming webhooks. URL looks like https://chat.googleapis.com/v1/spaces/…/messages?key=…&token=…",
        secretKeepHint: "✓ A webhook is saved. Leave blank to keep the current URL.",
        secretPasteHint: "The URL includes a key and token. It is encrypted at rest; the space id is shown after save so you can tell which room it targets.",
      },
      {
        key: "performance.digest.project_cap",
        label: "Projects shown before collapsing",
        type: "number",
        hint: "Projects listed on their own line in the By-project section; the rest collapse into a single \"and N more\" line.",
      },
      {
        key: "performance.digest.project_name_cap",
        label: "Names shown per project line",
        type: "number",
        hint: "Behind-KPI names listed inside one project's line before the rest collapse into a count.",
      },
    ],
  },
  {
    title: "Project status digest",
    tab: "Report",
    fields: [
      {
        key: "performance.digest.project.enabled",
        label: "Send project status digest to Google Chat",
        type: "boolean",
        hint: "Posts a parent summary into Google Chat, then one threaded reply per project: what changed, stuck, missing QA. Same webhook as the KPI digest, its own schedule.",
      },
      {
        key: "performance.digest.project.cadence",
        label: "Cadence",
        type: "select",
        options: ["weekly", "daily"],
        optionLabels: { weekly: "Weekly (Monday → Monday)", daily: "Daily (yesterday)" },
        hint: "Weekly reports the week that closed, on the weekday below. Daily reports every working day: the previous working day's activity, except Monday, which recaps the whole week that just closed instead of just the weekend. Daily stays quiet on weekends and Indonesian public holidays — it ignores the weekday below.",
      },
      {
        key: "performance.digest.project.weekday",
        label: "Send on (Jakarta)",
        type: "select",
        options: ["1", "2", "3", "4", "5", "6", "7"],
        optionLabels: {
          "1": "Monday", "2": "Tuesday", "3": "Wednesday", "4": "Thursday",
          "5": "Friday", "6": "Saturday", "7": "Sunday",
        },
        showIf: (v) => v["performance.digest.project.cadence"] !== "daily",
      },
      { key: "performance.digest.project.hour", label: "Hour (0–23, Jakarta)", type: "number" },
      {
        key: "performance.digest.project.include_projects",
        label: "Projects to report",
        type: "picker",
        options_from: "projects",
        hint: "Tick the projects this digest covers. Leave every box clear to report all of them, including projects created later.",
      },
      {
        key: "performance.digest.project.epics_per_project",
        label: "Epics listed per project",
        type: "number",
        hint: "Most-active epics named on each card; the rest collapse into a count.",
      },
      {
        key: "performance.digest.project.detail_cap",
        label: "Issues listed per stuck/QA section",
        type: "number",
        hint: "Stuck and awaiting-test issues named on each card before the rest collapse into a count (the Jira search button always covers all of them).",
      },
      {
        key: "performance.digest.project.stuck_in_progress_hours",
        label: "Stuck after (hours in progress)",
        type: "number",
        hint: "Applies only when General → Data source → “Use Jira changelog for in-progress duration” is on. Without that sync the digest falls back to the calendar-day rule below and says so on the card.",
      },
      {
        key: "performance.digest.project.stale_in_progress_days",
        label: "Stuck after (days in progress, fallback)",
        type: "number",
        hint: "Calendar days an issue has sat in an in-progress status, derived from history snapshots.",
      },
      {
        key: "performance.digest.project.lookback_days",
        label: "Current-state lookback (days)",
        type: "number",
        hint: "How far back to read current status so stuck and to-test items are not missed when nobody touched them this week.",
      },
      { key: "performance.digest.project.status_in_progress", label: "Statuses — in progress", type: "list" },
      { key: "performance.digest.project.status_testing", label: "Statuses — waiting for test", type: "list" },
      { key: "performance.digest.project.status_acceptance", label: "Statuses — awaiting acceptance", type: "list" },
      { key: "performance.digest.project.status_shipped", label: "Statuses — shipped", type: "list" },
      { key: "performance.digest.project.status_todo", label: "Statuses — not started", type: "list" },
      { key: "performance.digest.project.status_dropped", label: "Statuses — dropped (excluded)", type: "list" },
      {
        key: "performance.digest.project.exclude_issue_types",
        label: "Issue types to exclude",
        type: "picker",
        options_from: "issueTypes",
        hint: "Ticked types are dropped from the digest entirely — not counted, not listed, not shown under an epic. Leave clear to report every type.",
      },
      {
        key: "performance.digest.project.container_issue_types",
        label: "Container types (counted, but never “stuck”)",
        type: "picker",
        options_from: "issueTypes",
        hint: "Types that hold other work. They still appear in the counts, but an epic sitting in progress while its children run is not flagged as stuck.",
      },
      {
        key: "performance.digest.project.test_issue_types",
        label: "QA issue types",
        type: "list",
        hint: "Types counted as test work; those sitting in a not-started status become “test executions to run”.",
      },
    ],
  },
  {
    title: "People",
    tab: "General",
    fields: [
      { key: "performance.qa_division_names", label: "QA division names", type: "list", hint: "Roster divisions treated as QA (comma-separated)." },
      { key: "performance.test_engineer_roles", label: "Test-engineer role names", type: "list", hint: "Fallback QA match when a person has no roster division." },
      { key: "performance.full_access_pool", label: "Full-access pool (when no scope set)", type: "select", options: ["squad", "all"] },
      { key: "performance.unrestricted_when_roster_empty", label: "Let everyone see everyone while the roster is empty", type: "boolean", hint: "Off (recommended): with the squad pool and no roster members, people without a visibility scope see nobody until a roster exists. Admins always see everyone. Turn on only if that is what you want.", showIf: (v) => v["performance.full_access_pool"] !== "all" },
    ],
  },
  {
    title: "Status classification",
    tab: "Atlassian",
    fields: [
      { key: "performance.excluded_status_patterns", label: "Excluded status patterns", type: "list", hint: "Issues whose status name contains any of these are dropped from all throughput math." },
      { key: "performance.done_status_name_patterns", label: "Done — status name patterns", type: "list", hint: "Substring match, e.g. done, closed." },
      { key: "performance.done_status_category_keys", label: "Done — Jira category keys", type: "list" },
      { key: "performance.done_status_category_names", label: "Done — Jira category names", type: "list" },
      { key: "performance.done_status_reference_ids", label: "Done — status reference IDs", type: "list", hint: "Jira status IDs treated as done in database mode (synced by Sync from Jira)." },
      { key: "performance.in_progress_status_name_patterns", label: "In progress — status name patterns", type: "list" },
      { key: "performance.in_progress_status_category_keys", label: "In progress — Jira category keys", type: "list" },
      { key: "performance.in_progress_status_category_names", label: "In progress — Jira category names", type: "list" },
      { key: "performance.exclude_time_in_status_reference_ids", label: "Time-in-status — excluded status IDs", type: "list", hint: "Status IDs never counted toward in-progress duration. May be empty." },
    ],
  },
  {
    title: "Jira issue classification",
    tab: "Atlassian",
    fields: [
      { key: "performance.jira_classification.work_item_types", label: "Work item issue types", type: "list", hint: "Issue types that are delivery work (for example Story, Task, Sub-task). Defect and bug types are set under Quality issue types below, and test and container types under the project status digest. A type can have only one of these identities." },
      { key: "performance.jira_classification.requirement_default_types", label: "Default requirement types", type: "list", hint: "Work item types that count as requirements in every project (default: Story). Task is not a requirement unless a project opts in explicitly under Project policies. Changing this does not change any published metric until a metric policy is activated." },
      { key: "performance.jira_classification.other_types", label: "Other issue types", type: "list", hint: "Types that are deliberately not analysed (neither work, defects, tests nor containers)." },
    ],
  },
  {
    title: "Quality issue types",
    tab: "Atlassian",
    fields: [
      { key: "performance.defect_issue_type_names", label: "Defect issue-type names", type: "list", hint: "Exact (case-insensitive) issue-type names counted in the Defect column." },
      { key: "performance.bug_issue_type_names", label: "Bug issue-type names", type: "list", hint: "Exact issue-type names counted in the Bug column (2× score penalty)." },
      { key: "performance.ac_related_labels", label: "AC-related labels", type: "list", hint: "Jira labels marking a bug/defect as AC-related (People → Bug & Defects)." },
      { key: "performance.non_ac_related_labels", label: "Non-AC-related labels", type: "list", hint: "Jira labels marking a bug/defect as non-AC-related." },
    ],
  },
  {
    title: "QA rituals",
    tab: "Atlassian",
    fields: [
      {
        key: "performance.qa_ritual.match.prep",
        label: "Title — test data preparation",
        type: "text",
        hint: "Substring in the Jira summary. First match wins (prep → scenario → executions → review).",
      },
      { key: "performance.qa_ritual.match.scenario", label: "Title — test scenario creation", type: "text" },
      { key: "performance.qa_ritual.match.exec_positive", label: "Title — test execution (positive)", type: "text" },
      { key: "performance.qa_ritual.match.exec_negative", label: "Title — test execution (negative)", type: "text" },
      { key: "performance.qa_ritual.match.exec_exploratory", label: "Title — test execution (exploratory)", type: "text" },
      { key: "performance.qa_ritual.match.review", label: "Title — review test doc QA", type: "text" },
      {
        key: "performance.qa_ritual.hidden_projects",
        label: "Hidden project tabs",
        type: "list",
        hint: "Jira project keys hidden on QA → Rituals (e.g. OPK, GROWPAY). Leave empty to show every project.",
      },
    ],
  },
  {
    title: "Thresholds",
    tab: "Report",
    fields: [
      { key: "performance.kpi_green_min_ratio", label: "KPI green — minimum completion ratio", type: "number" },
      { key: "performance.kpi_yellow_min_ratio", label: "KPI yellow — minimum completion ratio", type: "number" },
      { key: "performance.expected_sp_per_week", label: "Expected SP per week", type: "number", hint: "Capacity for a full 5-working-day week. Expected SP for a range = this × working days ÷ 5, so a 2-week range is twice this. Drives Capacity and utilization." },
      { key: "performance.utilization_under_max_ratio", label: "Under-utilized below", type: "number" },
      { key: "performance.utilization_over_min_ratio", label: "Over-utilized above", type: "number" },
      { key: "performance.high_carry_over_min_rate", label: "High carry-over at or above", type: "number", hint: "Share of a person's issues spanning more than one sprint (0–1). Flags them in the Performance attention strip." },
      { key: "performance.attention_excluded_roles", label: "Roles excluded from attention strip", type: "list", hint: "Exact role names (case-insensitive), e.g. PM, EM — never flagged regardless of KPI/utilization/carry-over." },
      {
        key: "performance.wip_excluded_issue_types",
        label: "Issue types excluded from WIP count",
        type: "picker",
        options_from: "issueTypes",
        hint: "Ticked types never count as \"in progress\" work — on the WIP column, \"Needs a conversation\", the Workload WIP matrix/charts, or the Gantt's In progress cards. Use this for types that sit In Progress as a container (e.g. a Story whose subtasks are the real parallel work). Doesn't affect completed or backlog totals. Leave clear to exclude nothing.",
      },
      { key: "performance.bug_budget_per_squad", label: "Bug budget per squad", type: "number", hint: "Leaderboard flags squads whose Bug count exceeds this (0 = no budget / never over). A simple count per squad; the cost-weighted team budgets are under Atlassian > Bug budget." },
      { key: "performance.estimation_dominance_order", label: "Estimation dominance order", type: "list", hint: "Tie-break order for the dominant estimation classification." },
    ],
  },
  {
    title: "Working days & holidays",
    tab: "Report",
    fields: [
      { key: "performance.use_indonesian_holidays", label: "Exclude Indonesian public holidays", type: "boolean" },
      { key: "performance.indonesian_holidays", label: "Public holiday dates", type: "multiline-list", hint: "One YYYY-MM-DD date per line (or comma-separated). Update when the yearly SKB dates are announced. Personal leave is not this list — use Team Roster → On leave." },
    ],
  },
  {
    title: "Jira custom fields",
    tab: "Atlassian",
    fields: [
      { key: "jira.field_story_points", label: "Story points", type: "text" },
      { key: "jira.field_story_point_estimate", label: "Story point estimate", type: "text" },
      { key: "jira.field_sprint", label: "Sprint", type: "text" },
      { key: "jira.field_tester", label: "Tester assignee", type: "text" },
      { key: "jira.field_owner", label: "Ownership", type: "text" },
      { key: "jira.field_engineer", label: "Engineer assignee", type: "text" },
      { key: "jira.field_severity", label: "Severity", type: "text", hint: "Custom field for defect/bug severity, e.g. customfield_10069." },
      { key: "jira.field_actual_start", label: "Actual start", type: "text" },
      { key: "jira.field_actual_end", label: "Actual end", type: "text", hint: "Field IDs like customfield_10029 — check /rest/api/3/field on your instance." },
      { key: "jira.field_service", label: "Service / feature", type: "text", hint: "Custom field id for the service/feature (People → Bug & Defects grouping). Empty = none." },
      { key: "jira.field_epic_link", label: "Epic Link", type: "text", hint: "Company-managed Epic Link field id (often customfield_10014). Falls back to standard parent." },
    ],
  },
  {
    title: "Pagination & cache",
    tab: "General",
    fields: [
      { key: "performance.list_per_page", label: "Team list rows per page (max 50)", type: "number" },
      { key: "performance.user_issues_per_page", label: "User detail issues per page", type: "number" },
      { key: "performance.cache_minutes_team", label: "Team cache TTL (minutes)", type: "number" },
      { key: "performance.cache_minutes_user_detail", label: "User detail cache TTL (minutes)", type: "number" },
      { key: "performance.cache_minutes_filter_options", label: "Filter options cache TTL (minutes)", type: "number" },
    ],
  },
  {
    title: "UI flags",
    tab: "Report",
    fields: [
      { key: "performance.show_kpi_status", label: "Show KPI status column", type: "boolean" },
      { key: "performance.show_completion_badge", label: "Show completion badge", type: "boolean" },
      { key: "performance.show_attention_summary", label: "Show attention summary", type: "boolean" },
    ],
  },
];

export default function GeneralSettingsForm({
  settings,
  readOnly,
  secretsSaved,
  secretsHints = {},
  atlassianBackfill,
  atlassianJiraSyncHistory,
  atlassianCustomJqlSync,
  atlassianCustomJqlSyncHistory,
  githubTools,
  githubDocsStatus,
  atlassianBugBudget,
  kpiDigestHistory,
  projectDigestHistory,
  kpiDigestHealth,
  projectDigestHealth,
  initialKpiLog = null,
  initialProjectDigestLog = null,
  projectOptions = [],
  issueTypeOptions = [],
}: Props) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, unknown>>(settings);
  // The active tab lives in ?tab= so it survives reloads, can be linked to, and works with browser history.
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab")?.toLowerCase();
  const tab: Tab = TABS.find((t) => t.toLowerCase() === tabParam) ?? "General";
  function setTab(next: Tab) {
    const url = new URL(window.location.href);
    if (next === "General") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next.toLowerCase());
    window.history.pushState(null, "", url);
  }
  // What the server last confirmed. "Unsaved" means the form differs from this.
  const [baseline, setBaseline] = useState<Record<string, unknown>>(settings);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [testStatus, setTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [confluenceTestStatus, setConfluenceTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [githubTestStatus, setGithubTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [testingConfluence, setTestingConfluence] = useState(false);
  const [testingGithub, setTestingGithub] = useState(false);
  const [disconnectingGithubOauth, setDisconnectingGithubOauth] = useState(false);
  const [sendingDigest, setSendingDigest] = useState(false);
  // Seeded from the most recent send-history row so the outcome survives a
  // reload, then replaced by whatever the test send returns.
  const [digestLog, setDigestLog] = useState<DigestSendLog | null>(initialKpiLog);
  const [sendingProjectDigest, setSendingProjectDigest] = useState(false);
  const [projectDigestLog, setProjectDigestLog] = useState<DigestSendLog | null>(
    initialProjectDigestLog
  );
  const [syncingScm, setSyncingScm] = useState(false);
  const [scmSyncStatus, setScmSyncStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  // Match API default (last 14 days). Change this date to backfill older dashboard data.
  const [scmSyncStart, setScmSyncStart] = useState(() => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - 14);
    return d.toISOString().slice(0, 10);
  });
  const stuckHoursInactive =
    !Boolean(values["performance.use_jira_changelog_in_progress_duration"]) &&
    Number(values["performance.digest.project.stuck_in_progress_hours"]) > 0;

  async function handleTestConnection() {
    setTesting(true);
    setTestStatus(null);
    try {
      const res = await fetch("/api/settings/jira/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: values["jira.url"],
          username: values["jira.username"],
          token: values["jira.api_token"],
        }),
      });
      const data = await res.json();
      setTestStatus({ ok: res.ok && data.success, msg: data.message ?? "Test failed." });
    } catch {
      setTestStatus({ ok: false, msg: "Network error. Please try again." });
    } finally {
      setTesting(false);
    }
  }

  async function handleTestConfluenceConnection() {
    setTestingConfluence(true);
    setConfluenceTestStatus(null);
    try {
      const res = await fetch("/api/settings/confluence/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: values["jira.url"],
          username: values["jira.username"],
          token: values["jira.api_token"],
        }),
      });
      const data = await res.json();
      setConfluenceTestStatus({ ok: res.ok && data.success, msg: data.message ?? "Test failed." });
    } catch {
      setConfluenceTestStatus({ ok: false, msg: "Network error. Please try again." });
    } finally {
      setTestingConfluence(false);
    }
  }

  async function handleTestGithubConnection() {
    setTestingGithub(true);
    setGithubTestStatus(null);
    try {
      const res = await fetch("/api/settings/github/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_url: values["github.api_url"],
          org: values["github.org"],
          token: values["github.api_token"],
          auth_mode: values["github.auth_mode"],
        }),
      });
      const data = await res.json();
      setGithubTestStatus({ ok: res.ok && data.success, msg: data.message ?? "Test failed." });
    } catch {
      setGithubTestStatus({ ok: false, msg: "Network error. Please try again." });
    } finally {
      setTestingGithub(false);
    }
  }

  const dirty = useMemo(() => JSON.stringify(values) !== JSON.stringify(baseline), [values, baseline]);
  useEffect(() => {
    if (!dirty || readOnly) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, readOnly]);

  function setValue(key: string, value: unknown) {
    setValues((v) => ({ ...v, [key]: value }));
  }

  async function handleSave() {
    if (saving) return;
    const submitted = values;
    setSaving(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: values }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setStatus({ ok: true, msg: "Settings saved. Performance cache invalidated." });
        // A saved secret is never sent back to the browser — clear the pasted
        // value so the field reverts to its "saved" placeholder + masked hint
        // instead of still showing the raw paste as if it were unsaved.
        const changed = new Set<string>(data.changed ?? []);
        const secretKeys = GROUPS.flatMap((g) => g.fields)
          .filter((f) => f.type === "secret" && changed.has(f.key))
          .map((f) => f.key);
        const confirmed = { ...submitted };
        for (const key of secretKeys) confirmed[key] = "";
        setBaseline(confirmed);
        if (secretKeys.length > 0) {
          setValues((v) => {
            const next = { ...v };
            for (const key of secretKeys) next[key] = "";
            return next;
          });
        }
        // Re-fetch server-computed secretsSaved/secretsHints (e.g. the masked
        // webhook preview) against the value that was just saved.
        router.refresh();
      } else {
        setStatus({ ok: false, msg: data.message ?? "Failed to save settings." });
      }
    } catch {
      setStatus({ ok: false, msg: "Network error. Please try again." });
    } finally {
      setSaving(false);
    }
  }

  async function handleSyncScmNow() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(scmSyncStart)) {
      setScmSyncStatus({ ok: false, msg: "Pick a valid sync start date (YYYY-MM-DD)." });
      return;
    }
    setSyncingScm(true);
    setScmSyncStatus(null);
    try {
      const res = await fetch("/api/scm/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start_date: scmSyncStart }),
      });
      const data = await res.json().catch(() => null);
      if (!data || typeof data !== "object") {
        setScmSyncStatus({ ok: false, msg: `Sync failed with HTTP ${res.status}. Check server logs for details.` });
        return;
      }
      if (res.ok && data.success) {
        const at = String(data.synced_at ?? "");
        setValue("scm.last_sync_at", at);
        setScmSyncStatus({ ok: true, msg: data.message ?? "Sync completed." });
        router.refresh();
      } else {
        const debug = data?.debug as
          | {
              github?: {
                enabled?: boolean;
                org_set?: boolean;
                auth_mode?: string;
                pat_saved?: boolean;
                oauth_saved?: boolean;
              };
            }
          | undefined;
        const hints: string[] = [];
        if (debug?.github) {
          if (!debug.github.enabled) hints.push("enable GitHub integration");
          if (!debug.github.org_set) hints.push("set GitHub organization");
          if (debug.github.auth_mode === "oauth" && !debug.github.oauth_saved) hints.push("connect GitHub OAuth");
          if (debug.github.auth_mode !== "oauth" && !debug.github.pat_saved) hints.push("save GitHub PAT");
        }
        const hintText = hints.length ? ` Missing setup: ${hints.join(", ")}.` : "";
        setScmSyncStatus({ ok: false, msg: `${data.message ?? "Sync failed."}${hintText}` });
        router.refresh();
      }
    } catch {
      setScmSyncStatus({ ok: false, msg: "Network error. Please try again." });
    } finally {
      setSyncingScm(false);
    }
  }

  async function sendDigest(
    path: string,
    setBusy: (busy: boolean) => void,
    setLog: (log: DigestSendLog) => void
  ) {
    setBusy(true);
    try {
      const res = await fetch(path, { method: "POST" });
      const data = await res.json();
      setLog(
        readLog(data.last_send) ?? {
          at: new Date().toISOString(),
          ok: false,
          trigger: "manual",
          message: data.message ?? `Send failed with HTTP ${res.status}.`,
        }
      );
    } catch {
      setLog({
        at: new Date().toISOString(),
        ok: false,
        trigger: "manual",
        message: "Network error. Please try again.",
      });
    } finally {
      setBusy(false);
    }
  }

  function handleConnectGithubOauth() {
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a route handler that redirects to GitHub, not a page
    window.location.assign("/api/settings/github/oauth/start");
  }

  async function handleDisconnectGithubOauth() {
    setDisconnectingGithubOauth(true);
    setGithubTestStatus(null);
    try {
      const res = await fetch("/api/settings/github/oauth/disconnect", { method: "POST" });
      const data = await res.json();
      if (res.ok && data.success) {
        setValue("github.oauth_connected_account", "");
        setValue("github.auth_mode", "pat");
        setGithubTestStatus({ ok: true, msg: data.message ?? "GitHub OAuth disconnected." });
      } else {
        setGithubTestStatus({ ok: false, msg: data.message ?? "Failed to disconnect OAuth." });
      }
    } catch {
      setGithubTestStatus({ ok: false, msg: "Network error. Please try again." });
    } finally {
      setDisconnectingGithubOauth(false);
    }
  }

  return (
    <div className="space-y-4">
      <SettingsTabs tabs={TABS} active={tab} onSelect={setTab} description={TAB_HINT[tab]} />

      <div id="settings-tabpanel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`} className="space-y-5">
      {GROUPS.filter((g) => g.tab === tab).map((group) => (
        <SettingsSectionCard key={group.title} title={group.title} icon={GROUP_ICON} badge={GROUP_BADGES[group.title] ? <SettingsStatusBadge>{GROUP_BADGES[group.title]}</SettingsStatusBadge> : undefined}>
          <div className="grid gap-4 sm:grid-cols-2">
            {group.fields
              .filter((field) => !field.showIf || field.showIf(values))
              .map((field) => {
              const value = values[field.key];
              return (
                <div
                  key={field.key}
                  className={field.type === "multiline-list" || field.type === "picker" ? "sm:col-span-2" : ""}
                >
                  {field.type === "boolean" ? (
                    <SettingsCheckboxCard
                      id={field.key}
                      label={field.label}
                      hint={field.hint}
                      checked={Boolean(value)}
                      disabled={readOnly}
                      onChange={(checked) => setValue(field.key, checked)}
                    />
                  ) : (
                    <>
                      <label htmlFor={field.key} className="mb-1.5 block text-sm font-semibold text-slate-800">
                        {field.label}
                      </label>
                      {field.type === "picker" ? (
                        <CheckboxPicker
                          selected={Array.isArray(value) ? value.map(String) : []}
                          options={
                            field.options_from === "issueTypes" ? issueTypeOptions : projectOptions
                          }
                          noun={field.options_from === "issueTypes" ? "issue types" : "projects"}
                          emptyMeans={
                            field.key.endsWith("include_projects")
                              ? "All projects"
                              : "Nothing excluded"
                          }
                          disabled={readOnly}
                          onChange={(next) => setValue(field.key, next)}
                        />
                      ) : field.type === "multiline-list" ? (
                        <textarea
                          id={field.key}
                          rows={8}
                          disabled={readOnly}
                          value={Array.isArray(value) ? value.join("\n") : String(value ?? "")}
                          onChange={(e) =>
                            setValue(
                              field.key,
                              e.target.value.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)
                            )
                          }
                          className={`${SETTINGS_INPUT_CLASS} font-mono`}
                        />
                      ) : field.type === "select" ? (
                        <select
                          id={field.key}
                          disabled={readOnly}
                          value={String(value ?? "")}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const numeric = field.options?.every((o) => /^\d+$/.test(o));
                            setValue(field.key, numeric ? Number(raw) : raw);
                          }}
                          className={SETTINGS_INPUT_CLASS}
                        >
                          {field.options!.map((o) => (
                            <option key={o} value={o}>
                              {field.optionLabels?.[o] ?? o}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          id={field.key}
                          type={field.type === "number" ? "number" : field.type === "secret" ? "password" : "text"}
                          step="any"
                          disabled={
                            readOnly ||
                            field.key === "scm.last_sync_at" ||
                            field.key === "github.oauth_connected_account"
                          }
                          autoComplete={field.type === "secret" ? "new-password" : undefined}
                          placeholder={field.type === "secret" && secretsSaved[field.key] ? "••••••••••••••" : undefined}
                          value={
                            field.type === "list" && Array.isArray(value)
                              ? value.join(", ")
                              : String(value ?? "")
                          }
                          onChange={(e) =>
                            setValue(
                              field.key,
                              field.type === "number"
                                ? Number(e.target.value)
                                : field.type === "list"
                                  ? e.target.value.split(",").map((s) => s.trim()).filter(Boolean)
                                  : e.target.value
                            )
                          }
                          className={SETTINGS_INPUT_CLASS}
                        />
                      )}
                      {field.hint && <p className={`mt-1.5 ${SETTINGS_HINT_CLASS}`}>{field.hint}</p>}
                      {field.type === "secret" &&
                        (secretsSaved[field.key] && !String(value ?? "") ? (
                          <div className="mt-1 space-y-1">
                            <p className="text-xs text-emerald-700">
                              {field.secretKeepHint ??
                                "✓ A token is saved. Leave blank to keep the current token."}
                            </p>
                            {secretsHints[field.key] ? (
                              <p
                                className="text-xs font-mono text-slate-600 break-all"
                                title="Space id is visible; key and token stay redacted"
                              >
                                {secretsHints[field.key]}
                              </p>
                            ) : null}
                          </div>
                        ) : (
                          <p className={`mt-1.5 ${SETTINGS_HINT_CLASS}`}>
                            {field.secretPasteHint ??
                              "Paste a PAT with read access. Tokens are stored server-side and never sent back to the browser."}
                          </p>
                        ))}
                    </>
                  )}
                </div>
              );
            })}
          </div>
          {group.title === "Data source" && (
            <JiraSyncScheduleCard values={values} onChange={setValue} readOnly={readOnly} />
          )}
          {group.title === "KPI & awareness digest" && !readOnly && (
            <SendPanel
              label="Send test digest now"
              busy={sendingDigest}
              log={digestLog}
              note="Posts a real message into the space immediately, ignoring the weekday and hour above. Uses the saved webhook, so save first."
              onSend={() =>
                void sendDigest("/api/settings/digest/test", setSendingDigest, setDigestLog)
              }
            />
          )}
          {group.title === "Project status digest" && !readOnly && (
            <SendPanel
              label="Send project status now"
              busy={sendingProjectDigest}
              log={projectDigestLog}
              note="Posts a parent overview, then one threaded reply per project (≈1s apart for Chat quotas). A manual send ignores the schedule and the weekend/holiday rule; uses the saved webhook."
              onSend={() =>
                void sendDigest(
                  "/api/settings/digest/project-status/test",
                  setSendingProjectDigest,
                  setProjectDigestLog
                )
              }
            />
          )}
          {group.title === "KPI & awareness digest" && kpiDigestHealth && kpiDigestHealth.consecutiveCronFailures >= 2 && (
            <p className="mt-3 text-sm text-red-700">
              ⚠ The last {kpiDigestHealth.consecutiveCronFailures} scheduled sends failed.
              {kpiDigestHealth.lastCronSuccessAt
                ? ` Last successful scheduled send: ${sentWhen(kpiDigestHealth.lastCronSuccessAt)} WIB.`
                : " No successful scheduled send has ever been recorded."}
            </p>
          )}
          {group.title === "KPI & awareness digest" && kpiDigestHealth?.stale && (
            <p className="mt-3 text-sm text-red-700">
              ⚠ No successful scheduled send in over{" "}
              {Math.round((kpiDigestHealth.hoursSinceLastCronSuccess ?? 0) / 24)} days.
            </p>
          )}
          {group.title === "Project status digest" &&
            projectDigestHealth &&
            projectDigestHealth.consecutiveCronFailures >= 2 && (
              <p className="mt-3 text-sm text-red-700">
                ⚠ The last {projectDigestHealth.consecutiveCronFailures} scheduled sends failed.
                {projectDigestHealth.lastCronSuccessAt
                  ? ` Last successful scheduled send: ${sentWhen(projectDigestHealth.lastCronSuccessAt)} WIB.`
                  : " No successful scheduled send has ever been recorded."}
              </p>
            )}
          {group.title === "Project status digest" && projectDigestHealth?.stale && (
            <p className="mt-3 text-sm text-red-700">
              ⚠ No successful scheduled send in over{" "}
              {Math.round((projectDigestHealth.hoursSinceLastCronSuccess ?? 0) / 24)} days.
            </p>
          )}
          {group.title === "Project status digest" && stuckHoursInactive && (
            <p className="mt-3 text-sm text-amber-700">
              Stuck-after hours is set, but changelog in-progress duration is off (General → Data
              source). The digest uses calendar days until that sync is enabled.
            </p>
          )}
          {group.title === "KPI & awareness digest" && kpiDigestHistory && (
            <div className="mt-4">{kpiDigestHistory}</div>
          )}
          {group.title === "Project status digest" && projectDigestHistory && (
            <div className="mt-4">{projectDigestHistory}</div>
          )}
          {group.title === "Jira issue classification" && <JiraClassificationPanel readOnly={readOnly} />}
          {group.title === "Jira connection" && !readOnly && (
            <div className="mt-4 space-y-3">
              <div className="flex items-center gap-3">
                <button
                  onClick={handleTestConnection}
                  disabled={testing}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  {testing ? "Testing…" : "Test connection"}
                </button>
                {testStatus && (
                  <span className={`text-sm ${testStatus.ok ? "text-emerald-700" : "text-red-600"}`}>
                    {testStatus.msg}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={handleTestConfluenceConnection}
                  disabled={testingConfluence}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  {testingConfluence ? "Testing Confluence…" : "Test Confluence"}
                </button>
                {confluenceTestStatus && (
                  <span className={`text-sm ${confluenceTestStatus.ok ? "text-emerald-700" : "text-red-600"}`}>
                    {confluenceTestStatus.msg}
                  </span>
                )}
              </div>
            </div>
          )}
          {group.title === "Source control integration" && !readOnly && (
            <div className="mt-4 space-y-3">
              <div className="flex items-center gap-3">
                <button
                  onClick={handleConnectGithubOauth}
                  className="rounded-lg border border-indigo-300 px-4 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-50"
                >
                  Connect GitHub OAuth
                </button>
                <button
                  onClick={() => void handleDisconnectGithubOauth()}
                  disabled={disconnectingGithubOauth}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  {disconnectingGithubOauth ? "Disconnecting…" : "Disconnect GitHub OAuth"}
                </button>
                <span className="text-xs text-slate-500">
                  OAuth account: {String(values["github.oauth_connected_account"] ?? "") || "not connected"}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={handleTestGithubConnection}
                  disabled={testingGithub}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  {testingGithub ? "Testing GitHub…" : "Test GitHub connection"}
                </button>
                {githubTestStatus && (
                  <span className={`text-sm ${githubTestStatus.ok ? "text-emerald-700" : "text-red-600"}`}>
                    {githubTestStatus.msg}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-sm text-slate-600" htmlFor="scm-sync-start-date">
                  Pull activity since
                </label>
                <input
                  id="scm-sync-start-date"
                  type="date"
                  value={scmSyncStart}
                  onChange={(e) => setScmSyncStart(e.target.value)}
                  disabled={syncingScm}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 disabled:opacity-60"
                />
                <button
                  onClick={() => void handleSyncScmNow()}
                  disabled={syncingScm || !scmSyncStart}
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {syncingScm ? "Syncing…" : "Sync source-control activity now"}
                </button>
                {scmSyncStatus && (
                  <span className={`text-sm ${scmSyncStatus.ok ? "text-emerald-700" : "text-red-600"}`}>
                    {scmSyncStatus.msg}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                Earlier start dates backfill the Performance Dashboard (PRs, commits). Long ranges can take several
                minutes.
              </p>
            </div>
          )}
        </SettingsSectionCard>
      ))}

      {tab === "Features" && (
        <SettingsSectionCard title="Menus & pages" icon={GROUP_ICON}>
        <div className="space-y-6">
          {FEATURE_GROUPS.map((group) => (
            <div key={group}>
              <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide mb-3">{group}</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                {FEATURES.filter((f) => f.group === group).map((f) => {
                  const hidden = sanitizeHidden(values[HIDDEN_FEATURES_SETTING_KEY]);
                  const shown = !hidden.includes(f.id);
                  return (
                    <SettingsCheckboxCard
                      key={f.id}
                      id={`feature-${f.id}`}
                      label={f.label}
                      hint={`${f.hint}${shown ? "" : " — hidden"}`}
                      checked={shown}
                      disabled={readOnly}
                      onChange={(checked) =>
                        setValue(HIDDEN_FEATURES_SETTING_KEY, checked ? hidden.filter((id) => id !== f.id) : [...hidden, f.id])
                      }
                    />
                  );
                })}
              </div>
            </div>
          ))}
          <p className="text-xs text-slate-500">
            Ticked = shown. A hidden page leaves the menus and shows a &ldquo;turned off&rdquo; notice to everyone except admins, who can still open it by URL. Team performance, General, Branding &amp; Appearance, Authentication &amp; SSO and My account can&rsquo;t be hidden.
          </p>
        </div>
        </SettingsSectionCard>
      )}
      </div>

      {tab === "Atlassian" && (
        <div className="space-y-4">
          {atlassianBackfill}
          {atlassianJiraSyncHistory}
          {atlassianCustomJqlSync}
          {atlassianCustomJqlSyncHistory}
          {atlassianBugBudget}
        </div>
      )}
      {tab === "GitHub" && (
        <div className="space-y-4">
          {githubDocsStatus}
          {githubTools}
        </div>
      )}

      {!readOnly && (
        <SettingsSaveBar
          state={saving ? "saving" : status && !status.ok ? "error" : dirty ? "unsaved" : "saved"}
          message={status?.msg}
          scope="Saves every tab, not just this one."
          onSave={handleSave}
        />
      )}
    </div>
  );
}
