import { getCurrentUser, hasPermission } from "@/lib/auth";
import { getAllSettings, getCacheVersion, SECRET_SETTING_KEYS } from "@/lib/settings";
import { maskGoogleChatWebhookUrl } from "@/lib/performance/digest";
import { defaultJiraSyncStartDate } from "@/lib/performance/dates";
import { loadRecentCustomJqlSyncHistory, loadRecentSyncHistory } from "@/lib/performance/syncHistory";
import {
  DIGEST_ALERT_STALE_CADENCE_MULTIPLIER,
  evaluateDigestHealth,
  loadRecentDigestHistory,
  type DigestSendHistoryRow,
} from "@/lib/performance/digestSendHistory";
import { prisma } from "@/lib/db";
import { headers } from "next/headers";
import { requestOriginOf } from "@/lib/prism/docs/credentials";
import { docsSetupStatus } from "@/lib/prism/docs/status";
import GithubDocsStatus from "@/components/prism/docs/GithubDocsStatus";
import { SettingsPageHeader } from "@/components/settings/ui";
import GeneralSettingsForm from "@/components/GeneralSettingsForm";
import BackfillCard from "@/components/BackfillCard";
import CustomJqlSyncCard from "@/components/CustomJqlSyncCard";
import SyncHistoryPanel from "@/components/SyncHistoryPanel";
import BugBudgetSettings from "@/components/BugBudgetSettings";
import {
  loadActiveIssueTypeOptions,
  loadActiveProjectOptions,
} from "@/lib/performance/projectStatus";

export const dynamic = "force-dynamic";

/** The Settings page's "last send" panel wants a DigestSendLog; history rows
 *  carry the same facts under different field names. */
function logFromHistoryRow(row: DigestSendHistoryRow | undefined) {
  if (!row) return null;
  return {
    at: row.startedAt,
    ok: row.status === "success",
    skipped: row.status === "skipped",
    trigger: row.trigger === "cron" ? ("cron" as const) : ("manual" as const),
    message: row.summaryLine ?? row.error ?? "",
    week: row.scope,
  };
}

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) return null; // layout already redirects

  // General settings: admin only.
  if (!hasPermission(user, "manage_settings")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          General is available to admins, and to roles given General in Roles & Access.
        </p>
      </div>
    );
  }

  const isAdmin = user.role === "admin";
  const settings = await getAllSettings();
  // Never ship secret tokens to the client — redact and signal saved state.
  // Webhook URLs get a masked preview (space id visible) so admins can tell
  // which Chat space is wired without revealing key/token.
  const secretsSaved: Record<string, boolean> = {};
  const secretsHints: Record<string, string> = {};
  for (const key of SECRET_SETTING_KEYS) {
    secretsSaved[key] = Boolean(settings[key]);
    if (key === "performance.digest.webhook_url" && typeof settings[key] === "string") {
      const hint = maskGoogleChatWebhookUrl(settings[key] as string);
      if (hint) secretsHints[key] = hint;
    }
    settings[key] = "";
  }
  // GitHub Docs setup status (read-only; fixed sentences, counts and a public URL only). The request origin is used for the callback URL only when
  // APP_PUBLIC_URL is unset (the same rule the authorization request applies).
  const h = await headers();
  const docsStatus = await docsSetupStatus(requestOriginOf(h)).catch(() => null); // same origin helper as the authorization request and the code exchange
  const cacheVersion = await getCacheVersion();
  const historyCount = await prisma.jiraTableHistory.count();
  const issueCount = await prisma.jiraIssue.count({ where: { deletedAt: null } });
  // Options for the digest pickers — only projects/types with recent activity.
  const [projectOptions, issueTypeOptions, syncHistory, customJqlSyncHistory, digestHistory] = await Promise.all([
    loadActiveProjectOptions(),
    loadActiveIssueTypeOptions(),
    loadRecentSyncHistory(),
    loadRecentCustomJqlSyncHistory(),
    loadRecentDigestHistory(),
  ]);
  const webMigrateEnabled = process.env.ALLOW_WEB_MIGRATE === "true";
  const customJqlConfigRaw = settings["performance.jira.custom_jql_config"];
  const customJqlConfig =
    customJqlConfigRaw &&
    typeof customJqlConfigRaw === "object" &&
    "jql" in (customJqlConfigRaw as Record<string, unknown>)
      ? (customJqlConfigRaw as { jql: string; batchSize: number; maxIssues: number })
      : null;

  // Weekly digests measure staleness in ~3 cadence periods; the project
  // digest's cadence is a Setting, so its threshold is cadence-aware.
  const projectCadenceHours =
    settings["performance.digest.project.cadence"] === "daily" ? 24 : 24 * 7;
  const kpiHealth = evaluateDigestHealth(digestHistory.kpi, {
    enabled: Boolean(settings["performance.digest.enabled"]),
    staleAfterHours: 24 * 7 * DIGEST_ALERT_STALE_CADENCE_MULTIPLIER,
  });
  const projectHealth = evaluateDigestHealth(digestHistory.projectStatus, {
    enabled: Boolean(settings["performance.digest.project.enabled"]),
    staleAfterHours: projectCadenceHours * DIGEST_ALERT_STALE_CADENCE_MULTIPLIER,
  });

  return (
    <div>
      <SettingsPageHeader title="General" badge="PRD §11">
        Performance module configuration organized into tabs by area. Cache version:{" "}
        <code className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs text-slate-700">v{cacheVersion}</code>.
      </SettingsPageHeader>

      <GeneralSettingsForm
        settings={settings}
        readOnly={!hasPermission(user, "manage_settings")}
        secretsSaved={secretsSaved}
        secretsHints={secretsHints}
        projectOptions={projectOptions}
        issueTypeOptions={issueTypeOptions}
        atlassianBugBudget={<BugBudgetSettings />}
        atlassianBackfill={
          isAdmin ? (
            <BackfillCard
              enabled={webMigrateEnabled}
              historyCount={historyCount}
              issueCount={issueCount}
              defaultSyncStartDate={defaultJiraSyncStartDate()}
              lastSyncAt={typeof settings["performance.last_sync_at"] === "string"
                ? (settings["performance.last_sync_at"] as string)
                : null}
            />
          ) : null
        }
        atlassianJiraSyncHistory={
          <SyncHistoryPanel
            title="Jira sync history"
            emptyLabel="No Jira sync runs recorded yet."
            runs={syncHistory.jira}
          />
        }
        atlassianCustomJqlSync={
          isAdmin ? (
            <CustomJqlSyncCard enabled={webMigrateEnabled} initialConfig={customJqlConfig} />
          ) : null
        }
        atlassianCustomJqlSyncHistory={
          isAdmin ? (
            <SyncHistoryPanel
              title="Custom JQL sync history"
              emptyLabel="No custom JQL syncs recorded yet."
              runs={customJqlSyncHistory}
            />
          ) : null
        }
        githubDocsStatus={docsStatus ? <GithubDocsStatus status={docsStatus} /> : null}
        githubTools={
          <SyncHistoryPanel
            title="GitHub sync history"
            emptyLabel="No GitHub sync runs recorded yet."
            runs={syncHistory.github}
          />
        }
        kpiDigestHistory={
          <SyncHistoryPanel
            title="KPI digest send history"
            emptyLabel="No KPI digest sends recorded yet."
            runs={digestHistory.kpi}
          />
        }
        projectDigestHistory={
          <SyncHistoryPanel
            title="Project status digest send history"
            emptyLabel="No project status digest sends recorded yet."
            runs={digestHistory.projectStatus}
          />
        }
        kpiDigestHealth={kpiHealth}
        projectDigestHealth={projectHealth}
        initialKpiLog={logFromHistoryRow(digestHistory.kpi[0])}
        initialProjectDigestLog={logFromHistoryRow(digestHistory.projectStatus[0])}
      />
    </div>
  );
}
