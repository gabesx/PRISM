import {
  appOrigin,
  describeError,
  postGoogleChatWebhook,
  shortRange,
  weekIdJakarta,
  wibLabel,
  type DigestDueResult,
  type DigestPayload,
  type DigestScheduledOutcome,
  type DigestSendLog,
} from "./digest";
import {
  collectProjectStatus,
  loadProjectStatusConfig,
  type DigestCadence,
  type ProjectStatus,
  type ProjectStatusReport,
} from "./projectStatus";
import { getSetting, setSetting } from "@/lib/settings";
import { hourJakarta, isWorkingDay, localDateStr, previousWorkingDay, weekdayJakarta } from "./dates";
import { getPerfConfig } from "./config";
import { recordDigestSend } from "./digestSendHistory";

// The Project Status digest: one Chat card per project. Delayed (stuck) and
// waiting-for-QA counts lead the notification and each card; status narrative follows.
// Cadence and webhook are shared plumbing with the KPI digest (digest.ts).

/** Jakarta day (`YYYY-MM-DD`) or ISO week (`2026-W34`) last posted successfully.
 *  Cron-owned; absent from SETTING_DEFAULTS so a Settings save cannot clobber it. */
export const PROJECT_DIGEST_LAST_SENT_PERIOD_KEY = "performance.digest.project.last_sent_period";

/** Issues named inside one card's attention / testing lists, when a caller
 *  omits `detailCap` — the admin-tunable value lives on ProjectStatusConfig
 *  (performance.digest.project.detail_cap). */
const DEFAULT_DETAIL_CAP = 5;
/**
 * Last Monday 00:00 → this Monday 00:00, Jakarta — the full week that just
 * closed. Used for the "weekly" cadence (whatever day it's configured to
 * send on), and for the "daily" cadence's Monday recap (see `digestWindow`).
 */
export function mondayToMonday(now: Date): { since: Date; until: Date } {
  const today = localDateStr(now);
  const midnight = new Date(`${today}T00:00:00+07:00`);
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Mon = 0
  const thisMonday = new Date(midnight.getTime() - dow * 86_400_000);
  return { since: new Date(thisMonday.getTime() - 7 * 86_400_000), until: thisMonday };
}

/**
 * Previous working day 00:00 → today 00:00, Jakarta.
 *
 * Not simply "yesterday": on a Monday that would report Sunday and show an
 * empty day while Friday's work went unreported. Walking back to the last
 * working day means Monday covers Friday *and* the weekend, so nothing that
 * moved falls through the gap. Today is excluded — a morning run must not
 * report a few hours as a day.
 */
export function yesterdayToToday(now: Date, holidays: HolidayConfig): { since: Date; until: Date } {
  const today = localDateStr(now);
  const until = new Date(`${today}T00:00:00+07:00`);
  return { since: new Date(`${previousWorkingDay(today, holidays)}T00:00:00+07:00`), until };
}

/**
 * Daily cadence reports the previous working day — except on Monday, where
 * `yesterdayToToday` would only reach back to Friday (the weekend gap-fill),
 * leaving Monday–Thursday of the week that just closed unreported. Monday
 * instead recaps the whole closed week, same window the weekly cadence uses.
 */
export function digestWindow(
  now: Date,
  cadence: DigestCadence,
  holidays: HolidayConfig
): { since: Date; until: Date } {
  if (cadence !== "daily") return mondayToMonday(now);
  return weekdayJakarta(now) === 1 ? mondayToMonday(now) : yesterdayToToday(now, holidays);
}

export type HolidayConfig = { useIndonesianHolidays: boolean; indonesianHolidays: string[] };

export type ProjectDigestScheduleConfig = {
  enabled: boolean;
  webhookUrl: string;
  cadence: DigestCadence;
  weekday: number;
  hour: number;
  lastSentPeriod: string;
};

/** Daily = Jakarta calendar day; weekly = Jakarta ISO week. */
export function projectDigestPeriodId(now: Date, cadence: DigestCadence): string {
  return cadence === "daily" ? localDateStr(now) : weekIdJakarta(now);
}

/**
 * Whether the project-status digest should post on this cron tick.
 *
 * Daily cadence ignores weekday. Weekly still waits for the configured Jakarta
 * weekday. The configured Jakarta hour must match the current hour.
 */
export function projectDigestDue(
  now: Date,
  cfg: ProjectDigestScheduleConfig
): DigestDueResult {
  if (!cfg.enabled) return { due: false, reason: "disabled" };
  if (!cfg.webhookUrl) return { due: false, reason: "not_configured" };
  if (cfg.cadence !== "daily" && weekdayJakarta(now) !== cfg.weekday) {
    return { due: false, reason: "wrong_day" };
  }
  if (hourJakarta(now) !== cfg.hour) {
    return { due: false, reason: "wrong_hour" };
  }
  if (cfg.lastSentPeriod && cfg.lastSentPeriod === projectDigestPeriodId(now, cfg.cadence)) {
    return { due: false, reason: "already_sent" };
  }
  return { due: true };
}

/**
 * Whether a scheduled daily run should post today. Weekends and Indonesian
 * public holidays are silent — nobody wants a "0 issues changed" card on Idul
 * Fitri. The weekly cadence always posts on its configured weekday.
 */
export function dailySendSkipReason(
  now: Date,
  cadence: DigestCadence,
  holidays: HolidayConfig
): string | null {
  if (cadence !== "daily") return null;
  const today = localDateStr(now);
  if (isWorkingDay(today, holidays)) return null;
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  return dow === 0 || dow === 6
    ? `${today} is a weekend — daily digest stays quiet.`
    : `${today} is a public holiday — daily digest stays quiet.`;
}

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function issueLink(key: string, jiraUrl: string): string {
  return jiraUrl ? `<a href="${jiraUrl}/browse/${key}">${key}</a>` : key;
}

// Jira URLs stay well under any practical limit at this size, and a reader
// scrolling 50 stuck issues has bigger problems than a truncated list.
const JQL_KEY_CAP = 50;

/**
 * Issue-navigator link for an exact set of keys.
 *
 * Deliberately `key in (…)` rather than a status/date predicate: "stuck" is
 * computed from snapshot history, which is not a Jira field, so no JQL
 * expression reproduces it. Listing the keys guarantees the search shows
 * exactly what the card counted.
 */
export function jqlLink(jiraUrl: string, keys: string[]): string | null {
  if (!jiraUrl || keys.length === 0) return null;
  const jql = `key in (${keys.slice(0, JQL_KEY_CAP).join(", ")}) ORDER BY updated ASC`;
  return `${jiraUrl}/issues/?jql=${encodeURIComponent(jql)}`;
}

/** A bucket count, linked to the exact issues it tallies when there are any. */
function countLink(jiraUrl: string, keys: string[], count: number): string {
  const url = jqlLink(jiraUrl, keys);
  return url ? `<a href="${url}">${count}</a>` : String(count);
}

function epicLine(epic: ProjectStatus["epics"][number], jiraUrl: string): string {
  const parts = [
    epic.shipped > 0 ? `${epic.shipped} shipped` : null,
    epic.inProgress > 0 ? `${epic.inProgress} in progress` : null,
    epic.testing > 0 ? `${epic.testing} to test` : null,
    epic.acceptance > 0 ? `${epic.acceptance} awaiting acceptance` : null,
    epic.stuck > 0 ? `⚠️ ${epic.stuck} stuck` : null,
  ].filter(Boolean);
  const title = epic.summary ? escape(epic.summary.slice(0, 70)) : "(no epic)";
  const label = epic.key === "(no epic)" ? "Not under an epic" : `${issueLink(epic.key, jiraUrl)} ${title}`;
  return `<b>${label}</b><br>${epic.changed} changed · ${parts.join(" · ") || "no open work"}`;
}

function moreEpicsLine(rest: ProjectStatus["epics"], jiraUrl: string): string {
  const n = rest.length;
  const label = `and ${n} more ${n === 1 ? "epic" : "epics"}`;
  const keys = rest.map((e) => e.key).filter((k) => k !== "(no epic)");
  const url = jqlLink(jiraUrl, keys);
  return url ? `<i><a href="${url}">${label}</a></i>` : `<i>${label}</i>`;
}

/** Chat card link that works from incoming webhooks (fallback next to buttons). */
function chatLink(url: string, label: string): string {
  return `<${url}|${escape(label)}>`;
}

/** Chat enforces ~1 create/sec per space; burst posts break thread grouping. */
const WEBHOOK_POST_GAP_MS = process.env.VITEST ? 0 : 1_100;

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

export type ProjectStatusMessages = {
  /** Space notification + overview card (thread root). */
  parent: DigestPayload;
  /** One card each; posted as replies under the same thread. */
  projects: DigestPayload[];
  /** Client threadKey used to start the parent thread. */
  threadKey: string;
};

/**
 * Stable-enough thread id for one digest send. Includes a nonce so a manual
 * re-send starts a fresh thread instead of appending to an earlier one.
 */
export function projectStatusThreadKey(
  cadence: DigestCadence,
  until: Date,
  nonce: number | string = Date.now()
): string {
  return `project-status-${cadence}-${localDateStr(until)}-${nonce}`;
}

function projectStatusTotals(projects: ProjectStatus[]) {
  return projects.reduce(
    (acc, p) => ({
      changed: acc.changed + p.changed,
      shipped: acc.shipped + p.shipped,
      stuck: acc.stuck + p.stuck.length,
      testing: acc.testing + p.testing + p.pendingTestExecutions,
    }),
    { changed: 0, shipped: 0, stuck: 0, testing: 0 }
  );
}

function buildOverviewCard(args: {
  daily: boolean;
  range: string;
  totals: ReturnType<typeof projectStatusTotals>;
  lastSyncAt: string | null;
  usedCalendarFallback: boolean;
  untilDay: string;
}): unknown {
  const { daily, range, totals, lastSyncAt, usedCalendarFallback, untilDay } = args;
  return {
    cardId: `project-status-${untilDay}-overview`,
    card: {
      header: {
        title: daily ? "Daily project status" : "Weekly project status",
        subtitle: `${range} · ${daily ? "previous day" : "Monday to Monday"}`,
      },
      sections: [
        {
          widgets: [
            {
              decoratedText: {
                topLabel: "Delayed & waiting for QA",
                text: `${totals.stuck} delayed · ${totals.testing} waiting for QA`,
                wrapText: true,
              },
            },
            {
              decoratedText: {
                topLabel: "Across all projects",
                text: `${totals.changed} issues changed · ${totals.shipped} shipped`,
                wrapText: true,
              },
            },
            {
              decoratedText: {
                topLabel: "Last Jira sync",
                text: lastSyncAt ? wibLabel(lastSyncAt) : "never",
              },
            },
            ...(usedCalendarFallback
              ? [
                  {
                    textParagraph: {
                      text:
                        "<i>Stuck is measured in calendar days in progress — Jira changelog " +
                        "durations are not synced, so hour-level thresholds cannot apply yet.</i>",
                    },
                  },
                ]
              : []),
          ],
        },
      ],
    },
  };
}

function buildProjectCard(args: {
  project: ProjectStatus;
  daily: boolean;
  range: string;
  changedLabel: string;
  jiraUrl: string;
  epicsPerProject: number;
  detailCap?: number;
  origin: string | null;
  untilDay: string;
}): unknown {
  const {
    project: p,
    daily,
    range,
    changedLabel,
    jiraUrl,
    epicsPerProject,
    detailCap = DEFAULT_DETAIL_CAP,
    origin,
    untilDay,
  } = args;
  const shownEpics = p.epics.slice(0, epicsPerProject);
  const restEpics = p.epics.length - shownEpics.length;
  const sections: unknown[] = [];

  if (p.stuck.length > 0) {
    sections.push({
      header: "Delayed",
      widgets: [
        {
          textParagraph: {
            text:
              `<b>${p.stuck.length} stuck in progress</b><br>` +
              p.stuck
                .slice(0, detailCap)
                .map(
                  (s) =>
                    `${issueLink(s.key, jiraUrl)} ${escape((s.summary ?? "").slice(0, 55))}` +
                    `<br>　${s.age}${s.assignee ? ` · ${escape(s.assignee)}` : " · unassigned"}`
                )
                .join("<br>") +
              (p.stuck.length > detailCap
                ? `<br><i>+${p.stuck.length - detailCap} more — see the button below</i>`
                : ""),
          },
        },
      ],
    });
  }

  if (
    p.testing > 0 ||
    p.pendingTestExecutions > 0 ||
    p.inProgressTestExecutions > 0 ||
    p.testingTestExecutions > 0
  ) {
    sections.push({
      header: "Waiting for QA",
      widgets: [
        {
          textParagraph: {
            text:
              `<b>${countLink(jiraUrl, p.awaitingTest.map((i) => i.key), p.testing)} waiting for test</b>` +
              (p.testingTestExecutions > 0
                ? ` · <b>${countLink(jiraUrl, p.testingTestExecutionIssues.map((i) => i.key), p.testingTestExecutions)} test executions waiting for test</b>`
                : "") +
              (p.inProgressTestExecutions > 0
                ? ` · <b>${countLink(jiraUrl, p.inProgressTestExecutionIssues.map((i) => i.key), p.inProgressTestExecutions)} test executions in progress</b>`
                : "") +
              (p.pendingTestExecutions > 0
                ? ` · <b>${countLink(jiraUrl, p.pendingTestExecutionIssues.map((i) => i.key), p.pendingTestExecutions)} test executions to run</b>`
                : "") +
              (p.awaitingTest.length
                ? "<br>" +
                  p.awaitingTest
                    .slice(0, detailCap)
                    .map(
                      (i) =>
                        `${issueLink(i.key, jiraUrl)} ${escape((i.summary ?? "").slice(0, 60))}`
                    )
                    .join("<br>")
                : "") +
              (p.awaitingTest.length > detailCap
                ? `<br><i>+${p.awaitingTest.length - detailCap} more</i>`
                : ""),
          },
        },
      ],
    });
  }

  sections.push(
    {
      header: "What changed",
      widgets: [
        {
          decoratedText: {
            topLabel: changedLabel,
            text:
              `${p.changed} issues changed · ${p.shipped} shipped · ` +
              `${p.epics.length} ${p.epics.length === 1 ? "epic" : "epics"} active`,
            wrapText: true,
          },
        },
      ],
    },
    {
      header: "Epics",
      widgets: [
        ...shownEpics.map((e) => ({ textParagraph: { text: epicLine(e, jiraUrl) } })),
        ...(restEpics > 0
          ? [{ textParagraph: { text: moreEpicsLine(p.epics.slice(epicsPerProject), jiraUrl) } }]
          : []),
      ],
    },
    {
      header: "In progress",
      widgets: [
        {
          decoratedText: {
            topLabel: "Now",
            text:
              `${countLink(jiraUrl, p.inProgressIssues.map((i) => i.key), p.inProgress)} in progress · ` +
              `${countLink(jiraUrl, p.acceptanceIssues.map((i) => i.key), p.acceptance)} awaiting acceptance · ` +
              `${countLink(jiraUrl, p.todoIssues.map((i) => i.key), p.todo)} not started`,
            wrapText: true,
          },
        },
      ],
    }
  );

  // openLink buttons match the Chat card UI; also keep text links as a
  // fallback if a client mishandles button clicks on webhook posts.
  const stuckSearch = jqlLink(jiraUrl, p.stuck.map((s) => s.key));
  const testSearch = jqlLink(jiraUrl, p.awaitingTest.map((i) => i.key));
  const testingTestExecSearch = jqlLink(jiraUrl, p.testingTestExecutionIssues.map((i) => i.key));
  const inProgressTestExecSearch = jqlLink(
    jiraUrl,
    p.inProgressTestExecutionIssues.map((i) => i.key)
  );
  const toRunTestExecSearch = jqlLink(jiraUrl, p.pendingTestExecutionIssues.map((i) => i.key));
  const buttons = [
    stuckSearch
      ? {
          text: `All ${p.stuck.length} stuck in Jira`,
          onClick: { openLink: { url: stuckSearch } },
        }
      : null,
    testSearch
      ? {
          text: `All ${p.awaitingTest.length} to test`,
          onClick: { openLink: { url: testSearch } },
        }
      : null,
    testingTestExecSearch
      ? {
          text: `All ${p.testingTestExecutions} test executions waiting for test`,
          onClick: { openLink: { url: testingTestExecSearch } },
        }
      : null,
    inProgressTestExecSearch
      ? {
          text: `All ${p.inProgressTestExecutions} test executions in progress`,
          onClick: { openLink: { url: inProgressTestExecSearch } },
        }
      : null,
    toRunTestExecSearch
      ? {
          text: `All ${p.pendingTestExecutions} test executions to run`,
          onClick: { openLink: { url: toRunTestExecSearch } },
        }
      : null,
    origin ? { text: "Open Performance", onClick: { openLink: { url: `${origin}/performance` } } } : null,
  ].filter(Boolean);
  if (buttons.length > 0) {
    const linkParts = [
      stuckSearch ? chatLink(stuckSearch, `All ${p.stuck.length} stuck in Jira`) : null,
      testSearch ? chatLink(testSearch, `All ${p.awaitingTest.length} to test`) : null,
      testingTestExecSearch
        ? chatLink(testingTestExecSearch, `All ${p.testingTestExecutions} test executions waiting for test`)
        : null,
      inProgressTestExecSearch
        ? chatLink(inProgressTestExecSearch, `All ${p.inProgressTestExecutions} test executions in progress`)
        : null,
      toRunTestExecSearch
        ? chatLink(toRunTestExecSearch, `All ${p.pendingTestExecutions} test executions to run`)
        : null,
      origin ? chatLink(`${origin}/performance`, "Open Performance") : null,
    ].filter(Boolean) as string[];
    sections.push({
      widgets: [
        { buttonList: { buttons } },
        { textParagraph: { text: linkParts.join(" · ") } },
      ],
    });
  }

  return {
    cardId: `project-status-${untilDay}-${p.projectKey}`,
    card: {
      header: { title: p.projectKey, subtitle: `${range} · ${daily ? "daily" : "weekly"} status` },
      sections,
    },
  };
}

/**
 * Parent overview + one payload per project for threaded Chat posting.
 * `buildProjectStatusPayload` flattens these for callers that want one shape.
 */
export function buildProjectStatusMessages(args: {
  report: ProjectStatusReport;
  jiraUrl: string;
  epicsPerProject: number;
  detailCap?: number;
  origin: string | null;
  lastSyncAt: string | null;
  cadence?: DigestCadence;
  /** Override thread nonce (tests); default Date.now() so each send is fresh. */
  threadNonce?: number | string;
}): ProjectStatusMessages {
  const {
    report,
    jiraUrl,
    epicsPerProject,
    detailCap,
    origin,
    lastSyncAt,
    cadence = "weekly",
    threadNonce,
  } = args;
  const daily = cadence === "daily";
  const { projects, since, until } = report;
  const lastDay = new Date(until.getTime() - 86_400_000);
  const range = shortRange(localDateStr(since), localDateStr(lastDay));
  const untilDay = localDateStr(until);
  const threadKey = projectStatusThreadKey(cadence, until, threadNonce);

  const spanDays = Math.round((until.getTime() - since.getTime()) / 86_400_000);
  const changedLabel = !daily ? "This week" : spanDays <= 1 ? "Yesterday" : `Since ${range.split("–")[0]}`;

  const totals = projectStatusTotals(projects);
  const text =
    `${daily ? "Daily" : "Weekly"} project status · ` +
    `${totals.stuck} delayed · ${totals.testing} waiting for QA · ` +
    `${projects.length} ${projects.length === 1 ? "project" : "projects"} · ${range}`;

  const parent: DigestPayload = {
    text,
    cardsV2: [
      buildOverviewCard({
        daily,
        range,
        totals,
        lastSyncAt,
        usedCalendarFallback: report.usedCalendarFallback,
        untilDay,
      }),
    ],
    thread: { threadKey },
  };

  const projectPayloads: DigestPayload[] = projects.map((p) => ({
    text: `${p.projectKey} · ${range}`,
    cardsV2: [
      buildProjectCard({
        project: p,
        daily,
        range,
        changedLabel,
        jiraUrl,
        epicsPerProject,
        detailCap,
        origin,
        untilDay,
      }),
    ],
    thread: { threadKey },
  }));

  return { parent, projects: projectPayloads, threadKey };
}

/** Flat payload (overview + all project cards) — tests and single-message callers. */
export function buildProjectStatusPayload(args: {
  report: ProjectStatusReport;
  jiraUrl: string;
  epicsPerProject: number;
  detailCap?: number;
  origin: string | null;
  lastSyncAt: string | null;
  cadence?: DigestCadence;
  /** Override thread nonce (tests); default Date.now() so each send is fresh. */
  threadNonce?: number | string;
}): DigestPayload {
  const { parent, projects, threadKey } = buildProjectStatusMessages(args);
  return {
    text: parent.text,
    cardsV2: [...parent.cardsV2, ...projects.flatMap((p) => p.cardsV2)],
    thread: { threadKey },
  };
}

/** Build and post the project-status digest now, ignoring schedule gates. */
export async function sendProjectStatusNow(
  trigger: DigestSendLog["trigger"] = "manual"
): Promise<DigestSendLog> {
  const now = new Date();
  const at = now.toISOString();
  const webhook = String((await getSetting<string>("performance.digest.webhook_url")) ?? "").trim();
  // Period isn't known until cfg.cadence loads below; record() closes over
  // this mutable box so every return point can share one recording helper.
  let period: string | null = null;
  const record = (log: DigestSendLog) => recordDigestSend("project_status", period, now, log);
  if (!webhook) {
    return record({
      at,
      ok: false,
      trigger,
      message: "No Google Chat webhook saved — paste one above and save first.",
    });
  }

  try {
    const cfg = await loadProjectStatusConfig();
    period = projectDigestPeriodId(now, cfg.cadence);
    const perf = await getPerfConfig();
    const holidays = {
      useIndonesianHolidays: perf.useIndonesianHolidays,
      indonesianHolidays: perf.indonesianHolidays,
    };
    // A manual test send is a deliberate act, so it ignores the calendar; only
    // the schedule stays quiet on non-working days.
    const skip = trigger === "cron" ? dailySendSkipReason(now, cfg.cadence, holidays) : null;
    if (skip) return record({ at, ok: true, skipped: true, trigger, message: skip });
    const { since, until } = digestWindow(now, cfg.cadence, holidays);
    const report = await collectProjectStatus({ since, until, cfg });
    const messages = buildProjectStatusMessages({
      report,
      cadence: cfg.cadence,
      jiraUrl: String((await getSetting<string>("jira.url")) ?? "").replace(/\/+$/, ""),
      epicsPerProject: cfg.epicsPerProject,
      detailCap: cfg.detailCap,
      origin: appOrigin(),
      lastSyncAt: (await getSetting<string>("performance.last_sync_at")) || null,
    });

    // Parent starts the thread. Replies wait ≥1s (Chat space quota) and prefer
    // the thread.name Chat returns — threadKey alone often fans out as separate
    // top-level messages when posts land in the same second.
    const parentResult = await postGoogleChatWebhook(webhook, messages.parent);
    if (!parentResult.ok) {
      return record({
        at,
        ok: false,
        trigger,
        status: parentResult.status || undefined,
        message: parentResult.message,
      });
    }

    const replyThread: DigestPayload["thread"] = parentResult.threadName
      ? { name: parentResult.threadName, threadKey: messages.threadKey }
      : { threadKey: messages.threadKey };

    let replyOk = 0;
    const replyFailures: string[] = [];
    for (const projectPayload of messages.projects) {
      await sleep(WEBHOOK_POST_GAP_MS);
      const result = await postGoogleChatWebhook(webhook, {
        ...projectPayload,
        thread: replyThread,
      });
      if (result.ok) {
        replyOk += 1;
      } else {
        const title =
          (projectPayload.cardsV2[0] as { card?: { header?: { title?: string } } } | undefined)?.card
            ?.header?.title ?? "project";
        replyFailures.push(`${title}: ${result.message}`);
      }
    }

    if (replyFailures.length > 0) {
      return record({
        at,
        ok: false,
        trigger,
        message:
          `Posted overview, but ${replyFailures.length} of ${messages.projects.length} ` +
          `project replies failed (${replyOk} ok). ${replyFailures.slice(0, 3).join("; ")}`,
      });
    }

    return record({
      at,
      ok: true,
      trigger,
      status: parentResult.status || undefined,
      message:
        `${parentResult.message} Threaded ${messages.projects.length} project ` +
        `${messages.projects.length === 1 ? "reply" : "replies"}. ${messages.parent.text}`,
    });
  } catch (error) {
    return record({
      at,
      ok: false,
      trigger,
      message: `Project status digest failed: ${describeError(error)}`,
    });
  }
}

/**
 * Cron / local-ticker entry: post the project-status digest when cadence,
 * weekday, hour, and last-sent period say it's due. Independent of the KPI
 * digest — a failure here must not skip or be skipped by that send.
 */
export async function runScheduledProjectDigestIfDue(): Promise<DigestScheduledOutcome> {
  const now = new Date();
  const cadence =
    ((await getSetting<string>("performance.digest.project.cadence")) as DigestCadence) || "weekly";
  const cfg: ProjectDigestScheduleConfig = {
    enabled: Boolean(await getSetting<boolean>("performance.digest.project.enabled")),
    webhookUrl: String((await getSetting<string>("performance.digest.webhook_url")) ?? "").trim(),
    cadence,
    weekday: Number(await getSetting<number>("performance.digest.project.weekday")) || 1,
    hour: Number(await getSetting<number>("performance.digest.project.hour")) || 0,
    lastSentPeriod: String((await getSetting<string>(PROJECT_DIGEST_LAST_SENT_PERIOD_KEY)) ?? ""),
  };

  const decision = projectDigestDue(now, cfg);
  if (!decision.due) return { ran: false, reason: decision.reason };

  const log = await sendProjectStatusNow("cron");
  if (log.ok) {
    await setSetting(PROJECT_DIGEST_LAST_SENT_PERIOD_KEY, projectDigestPeriodId(now, cadence));
  }
  return { ran: log.ok, reason: log.ok ? "sent" : "send_failed" };
}
