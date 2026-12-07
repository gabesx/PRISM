import { getPerfConfig, type PerfConfig } from "./config";
import { getSetting, setSetting } from "@/lib/settings";
import { loadJiraUsers } from "./issues";
import { loadIssuesCached } from "./issues";
import { applyRosterProfile, loadRosterContext } from "./roster";
import { hourJakarta, localDateStr, round2, weekdayJakarta } from "./dates";
import { ATTENTION_NAME_CAP, buildTeamRows, summarize, type TeamRow } from "./team";
import { loadLeaveDatesByUserId } from "./leave";
import { recordDigestSend } from "./digestSendHistory";

// Weekly leadership digest — one Google Chat card per ISO week.
// Spec: docs/superpowers/specs/2026-08-17-weekly-digest-design.md
//
// This module owns the payload and the send. `runScheduledDigestIfDue` is the
// weekly cron gate, called from GET /api/cron/sync; the Settings "Send test
// digest now" button calls `sendDigestNow` directly, bypassing every gate.

/**
 * Node's fetch (undici) throws a generic "fetch failed" for any connection-
 * level failure (DNS, TLS, refused/reset, timeout) — the actual reason lives
 * on `error.cause`, not `error.message`. Surface it so a failed send in
 * history is diagnosable without reading server logs.
 */
export function describeError(error: unknown): string {
  const err = error as { message?: string; cause?: unknown };
  const message = err?.message ?? String(error);
  const cause = err?.cause;
  const causeMessage = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : null;
  return causeMessage && !message.includes(causeMessage) ? `${message}: ${causeMessage}` : message;
}

const APP_TIMEZONE = process.env.APP_TIMEZONE ?? "Asia/Jakarta";
// Incoming webhooks live on exactly one host. A saved URL is admin-supplied,
// but pinning the host keeps a typo (or a pasted internal URL) from turning
// this into a request forwarder.
const WEBHOOK_HOST = "chat.googleapis.com";

/**
 * Client-safe preview of a saved Chat webhook. Keeps the space id visible so
 * admins can tell which room the digest targets; redacts key/token query
 * params (shows only the last 4 of `token` when present).
 */
export function maskGoogleChatWebhookUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "✓ A webhook is saved (URL could not be parsed for preview).";
  }
  if (parsed.hostname !== WEBHOOK_HOST) {
    return "✓ A webhook is saved (unexpected host — paste a Chat incoming-webhook URL).";
  }
  const spaceMatch = parsed.pathname.match(/\/spaces\/([^/]+)/);
  const space = spaceMatch?.[1] ?? "?";
  const token = parsed.searchParams.get("token") ?? "";
  const tokenTail = token.length >= 4 ? token.slice(-4) : token ? "••••" : "";
  const tokenBit = tokenTail ? `token=…${tokenTail}` : "token=…";
  return `https://${WEBHOOK_HOST}/v1/spaces/${space}/messages?key=…&${tokenBit}`;
}

export type DigestWindow = {
  start: string; // this week, inclusive Jakarta Y-m-d
  end: string;
  priorStart: string;
  priorEnd: string;
};

export type DigestSendLog = {
  at: string; // ISO instant of the attempt
  ok: boolean;
  trigger: "manual" | "cron";
  message: string;
  status?: number; // HTTP status when a request was actually made
  week?: string; // Jakarta ISO week the payload covered
  /** Ran, decided not to post (weekend/holiday) — neither success nor failure. */
  skipped?: boolean;
};

/** Settings key holding the Jakarta ISO week (`2026-W33`) the digest last
 *  posted successfully — the idempotency gate. Cron-owned; deliberately
 *  absent from SETTING_DEFAULTS so a Settings save cannot clobber it. */
export const DIGEST_LAST_SENT_WEEK_KEY = "performance.digest.last_sent_week";

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Reporting window, Jakarta-anchored to the ISO week.
 *
 * Sent on Monday: the full week that just closed (last Monday → yesterday,
 * i.e. Sunday). Sent on any other configured weekday: week-to-date instead —
 * this week's Monday through yesterday (today itself is excluded; a morning
 * tick must not report a partial today). So a Wednesday send covers
 * Monday–Tuesday, a Sunday send covers Monday–Saturday, growing back to a
 * full week once Monday comes around again. `priorStart`/`priorEnd` mirror
 * the exact same span one ISO week earlier, so the week-over-week comparison
 * stays apples-to-apples even when the current window is a partial week.
 */
export function jakartaWindow(now: Date): DigestWindow {
  const end = addDays(localDateStr(now), -1);
  const dow = weekdayJakarta(now); // 1=Mon..7=Sun
  const start = dow === 1 ? addDays(end, -6) : addDays(end, -(dow - 2));
  return { start, end, priorStart: addDays(start, -7), priorEnd: addDays(end, -7) };
}

/** Jakarta ISO week id, e.g. `2026-W33` (Monday-start, weeks belong to the
 *  year containing their Thursday). */
export function weekIdJakarta(now: Date): string {
  const d = new Date(`${localDateStr(now)}T00:00:00Z`);
  // Shift to the Thursday of this ISO week, then count weeks from Jan 4.
  const day = (d.getUTCDay() + 6) % 7; // Mon = 0
  d.setUTCDate(d.getUTCDate() - day + 3);
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = (jan4.getUTCDay() + 6) % 7;
  const week1Monday = new Date(jan4);
  week1Monday.setUTCDate(jan4.getUTCDate() - jan4Day);
  const week = Math.round((d.getTime() - week1Monday.getTime()) / (7 * 86_400_000)) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export type DigestScheduleConfig = {
  enabled: boolean;
  webhookUrl: string;
  weekday: number; // 1=Mon … 7=Sun, Jakarta
  hour: number; // 0–23, Jakarta
  lastSentWeek: string; // Jakarta ISO week last posted, "" if never
};

export type DigestDueReason =
  | "disabled"
  | "not_configured"
  | "wrong_day"
  | "wrong_hour"
  | "already_sent";

export type DigestDueResult = { due: true } | { due: false; reason: DigestDueReason };

/** Whether the weekly digest should post on this tick: the Jakarta weekday and hour must match, once per ISO week. */
export function digestDue(
  now: Date,
  cfg: DigestScheduleConfig
): DigestDueResult {
  if (!cfg.enabled) return { due: false, reason: "disabled" };
  if (!cfg.webhookUrl) return { due: false, reason: "not_configured" };
  if (weekdayJakarta(now) !== cfg.weekday) return { due: false, reason: "wrong_day" };
  if (hourJakarta(now) !== cfg.hour) {
    return { due: false, reason: "wrong_hour" };
  }
  if (cfg.lastSentWeek && cfg.lastSentWeek === weekIdJakarta(now)) {
    return { due: false, reason: "already_sent" };
  }
  return { due: true };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dayMonth(ymd: string): string {
  const [, m, d] = ymd.split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1]}`;
}

/** `11–17 Aug` when the months match, `28 Jul–3 Aug` when they don't, plain
 *  `16 Aug` for a single day (the daily project digest). */
export function shortRange(start: string, end: string): string {
  if (start === end) return dayMonth(end);
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  return sameMonth
    ? `${Number(start.slice(8))}–${dayMonth(end)}`
    : `${dayMonth(start)}–${dayMonth(end)}`;
}

/** WIB wall-clock label for an ISO instant, e.g. `17 Aug 08:04 WIB`. */
export function wibLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "never";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: APP_TIMEZONE,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
  return `${parts.replace(",", "")} WIB`;
}

/** Signed percentage change, or null when the prior window completed nothing
 *  (a ratio against zero is Infinity, which is not a number to show anyone). */
export function spDelta(current: number, prior: number): number | null {
  if (prior <= 0) return null;
  return Math.round(((current - prior) / prior) * 100);
}

export type DigestPayload = {
  text: string;
  cardsV2: unknown[];
  /**
   * Thread targeting for Chat webhooks. Prefer `name` (from a prior create
   * response) when replying; use `threadKey` to start a thread.
   */
  thread?: { threadKey?: string; name?: string };
};

export type GoogleChatPostResult = {
  ok: boolean;
  status: number;
  message: string;
  /** `spaces/…/threads/…` from Chat when the create response includes it. */
  threadName?: string;
};

// Defaults when a caller (tests, older payloads) omits the cap — the admin-
// tunable values live on PerfConfig (performance.digest.project_cap /
// project_name_cap) and are threaded in by sendDigestNow below.
const DEFAULT_PROJECT_CAP = 8;
const DEFAULT_PROJECT_NAME_CAP = 5;

export type ProjectDigestRow = {
  key: string;
  people: number;
  behind: number; // red KPI *and* has estimated points
  unestimated: number; // no story points at all — red for a different reason
  redNames: string[]; // worst completion first
  completed: number;
  assigned: number;
  priorCompleted: number;
};

/**
 * One row per Jira project, worst-completion names first, ordered by completed
 * points. `primary_project_key` is the person's most frequent project in the
 * window, so a row lands in exactly one project.
 */
export function groupByProject(thisRows: TeamRow[], priorRows: TeamRow[]): ProjectDigestRow[] {
  const priorByProject = new Map<string, number>();
  for (const r of priorRows) {
    const key = r.primary_project_key ?? "(no project)";
    priorByProject.set(key, (priorByProject.get(key) ?? 0) + r.completed_point);
  }

  const groups = new Map<string, TeamRow[]>();
  for (const r of thisRows) {
    const key = r.primary_project_key ?? "(no project)";
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }

  const out: ProjectDigestRow[] = [];
  for (const [key, members] of groups) {
    // Zero assigned points is red by definition (PRD §6.6) but means "nobody
    // estimated this", not "behind" — counting them together is what makes a
    // weekly digest read as a wall of red.
    const unestimated = members.filter((r) => r.total_point <= 0);
    const behind = members.filter((r) => r.kpi_state === "red" && r.total_point > 0);
    out.push({
      key,
      people: members.length,
      behind: behind.length,
      unestimated: unestimated.length,
      redNames: [...behind]
        .sort(
          (a, b) =>
            a.completion_rate - b.completion_rate ||
            a.name.toLowerCase().localeCompare(b.name.toLowerCase())
        )
        .map((r) => r.name),
      completed: round2(members.reduce((s, r) => s + r.completed_point, 0)),
      assigned: round2(members.reduce((s, r) => s + r.total_point, 0)),
      priorCompleted: round2(priorByProject.get(key) ?? 0),
    });
  }
  return out.sort((a, b) => b.completed - a.completed || a.key.localeCompare(b.key));
}

export function buildDigestPayload(args: {
  window: DigestWindow;
  weekId: string;
  thisRows: TeamRow[];
  priorRows: TeamRow[];
  showNames: boolean;
  lastSyncAt: string | null;
  appOrigin: string | null;
  projectCap?: number;
  projectNameCap?: number;
}): DigestPayload {
  const {
    window,
    weekId,
    thisRows,
    priorRows,
    showNames,
    lastSyncAt,
    appOrigin,
    projectCap = DEFAULT_PROJECT_CAP,
    projectNameCap = DEFAULT_PROJECT_NAME_CAP,
  } = args;
  const thisSummary = summarize(thisRows);
  const priorSummary = summarize(priorRows);

  const completed = thisSummary.total_completed_point;
  const priorCompleted = priorSummary.total_completed_point;
  const delta = spDelta(completed, priorCompleted);
  const deltaText = delta === null ? "n/a vs prior" : `${delta >= 0 ? "+" : ""}${delta}% SP`;

  const projects = groupByProject(thisRows, priorRows);
  // Red splits two ways and the digest says which: no estimate at all, versus
  // estimated work that did not finish. Only the latter is "behind".
  const unestimated = thisRows.filter((r) => r.total_point <= 0).length;
  const behindRows = thisRows.filter((r) => r.kpi_state === "red" && r.total_point > 0);
  const yellow = thisRows.filter((r) => r.kpi_state === "yellow").length;
  const green = thisRows.filter((r) => r.kpi_state === "green").length;
  const overUtilized = thisRows.filter((r) => r.utilization_status === "OVER_UTILIZED").length;

  // Worst completion first, then name — the order a manager reads down.
  const redNames = [...behindRows]
    .sort(
      (a, b) =>
        a.completion_rate - b.completion_rate ||
        a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    )
    .map((r) => r.name);
  const shown = redNames.slice(0, ATTENTION_NAME_CAP);
  const remainder = redNames.length - shown.length;

  const text =
    `Weekly digest · ${behindRows.length} behind` +
    (unestimated > 0 ? ` · ${unestimated} unestimated` : "") +
    ` · ${deltaText} · ${shortRange(window.start, window.end)}`;

  let attentionText: string;
  if (!showNames) {
    attentionText = `<b>Behind:</b> ${behindRows.length}`;
  } else if (redNames.length === 0) {
    attentionText = "No red KPI this window.";
  } else {
    attentionText =
      `<b>Behind (${redNames.length}):</b> ${shown.join(", ")}` +
      (remainder > 0 ? ` and ${remainder} more` : "");
  }
  attentionText += `<br><b>Over-utilized:</b> ${overUtilized}`;
  if (unestimated > 0) {
    attentionText += `<br><b>No estimate:</b> ${unestimated} (counted red by the KPI, but nothing was pointed)`;
  }

  const shownProjects = projects.slice(0, projectCap);
  const restProjects = projects.slice(projectCap);
  const projectWidgets: unknown[] = shownProjects.map((p) => {
    const rate = p.assigned > 0 ? Math.round((p.completed / p.assigned) * 100) : null;
    const pDelta = spDelta(p.completed, p.priorCompleted);
    const flags = [
      p.behind > 0 ? `${p.behind} behind` : null,
      p.unestimated > 0 ? `${p.unestimated} unestimated` : null,
    ].filter(Boolean);
    const names =
      showNames && p.redNames.length
        ? `<br>${p.redNames.slice(0, projectNameCap).join(", ")}` +
          (p.redNames.length > projectNameCap
            ? ` +${p.redNames.length - projectNameCap}`
            : "")
        : "";
    return {
      decoratedText: {
        topLabel: p.key,
        text:
          `${p.completed}/${p.assigned} pts${rate === null ? "" : ` (${rate}%)`} · ` +
          `${p.people} ${p.people === 1 ? "person" : "people"}` +
          (flags.length ? ` · ${flags.join(" · ")}` : "") +
          (pDelta === null ? "" : ` · ${pDelta >= 0 ? "+" : ""}${pDelta}% vs prior`) +
          names,
        wrapText: true,
      },
    };
  });
  if (restProjects.length > 0) {
    const restCompleted = round2(restProjects.reduce((s, p) => s + p.completed, 0));
    projectWidgets.push({
      textParagraph: {
        text: `and ${restProjects.length} more ${restProjects.length === 1 ? "project" : "projects"} · ${restCompleted} pts completed`,
      },
    });
  }

  const sections: unknown[] = [
    {
      header: "All projects",
      widgets: [
        {
          decoratedText: {
            topLabel: "Completed story points",
            text:
              `${completed} (${thisSummary.member_count} people) vs ${priorCompleted} last week` +
              (delta === null ? " (n/a)" : ` (${delta >= 0 ? "+" : ""}${delta}%)`),
          },
        },
        {
          decoratedText: {
            topLabel: "KPI",
            text:
              `${behindRows.length} behind · ${yellow} yellow · ${green} green` +
              (unestimated > 0 ? ` · ${unestimated} unestimated` : ""),
          },
        },
      ],
    },
    { header: "By project", widgets: projectWidgets },
    { header: "Needs attention", widgets: [{ textParagraph: { text: attentionText } }] },
    {
      header: "Freshness",
      widgets: [
        {
          decoratedText: {
            topLabel: "Last Jira sync",
            text: lastSyncAt ? wibLabel(lastSyncAt) : "never",
          },
        },
      ],
    },
  ];

  // No public origin resolved → drop the button rather than link to localhost.
  if (appOrigin) {
    sections.push({
      widgets: [
        {
          buttonList: {
            buttons: [
              {
                text: "Open Team Performance",
                onClick: {
                  openLink: {
                    url: `${appOrigin}/performance?start_date=${window.start}&end_date=${window.end}`,
                  },
                },
              },
            ],
          },
        },
      ],
    });
  }

  const startYear = window.start.slice(0, 4);
  return {
    text,
    cardsV2: [
      {
        cardId: `weekly-digest-${weekId}`,
        card: {
          header: {
            title: "Weekly engineering digest",
            subtitle: `${shortRange(window.start, window.end)} ${startYear} · ${APP_TIMEZONE}`,
          },
          sections,
        },
      },
    ],
  };
}

/** Public origin for the card's button, or null when none is knowable. */
export function appOrigin(): string | null {
  const explicit = (process.env.APP_BASE_URL ?? "").trim().replace(/\/+$/, "");
  return explicit || null;
}

export async function postGoogleChatWebhook(
  url: string,
  payload: DigestPayload
): Promise<GoogleChatPostResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, status: 0, message: "Webhook URL is not a valid URL." };
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== WEBHOOK_HOST) {
    return {
      ok: false,
      status: 0,
      message: `Webhook must be an https://${WEBHOOK_HOST}/ incoming-webhook URL.`,
    };
  }

  // Thread start/reply needs messageReplyOption on the request URL only — never
  // rewrite the webhook saved in settings.
  if (payload.thread?.threadKey || payload.thread?.name) {
    parsed.searchParams.set("messageReplyOption", "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD");
  }

  const res = await fetch(parsed.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify(payload),
  });
  const raw = (await res.text().catch(() => "")).slice(0, 2_000);
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      message: `Google Chat returned ${res.status}. ${raw.slice(0, 300)}`.trim(),
    };
  }

  // Webhook creates only return name + thread.name — enough to chain replies
  // onto the parent thread reliably (threadKey alone can race under quota).
  let threadName: string | undefined;
  try {
    const json = JSON.parse(raw) as { thread?: { name?: string } };
    if (typeof json?.thread?.name === "string" && json.thread.name) {
      threadName = json.thread.name;
    }
  } catch {
    // empty / non-JSON success body — still count as posted
  }
  return { ok: true, status: res.status, message: "Posted to Google Chat.", threadName };
}

type DigestContext = {
  jiraUsers: Awaited<ReturnType<typeof applyRosterProfile>>;
  divisionOf: Awaited<ReturnType<typeof loadRosterContext>>["divisionOf"];
  leaveDatesByUserId: Awaited<ReturnType<typeof loadLeaveDatesByUserId>>;
};

/**
 * Jira users, roster, and leave — none of this depends on the report window,
 * so a two-window send (current + prior) must load it once, not twice.
 */
async function loadDigestContext(): Promise<DigestContext> {
  const rawUsers = await loadJiraUsers();
  const roster = await loadRosterContext(rawUsers);
  const jiraUsers = applyRosterProfile(roster, rawUsers);
  const leaveDatesByUserId = await loadLeaveDatesByUserId(jiraUsers.map((u) => u.id));
  return { jiraUsers, divisionOf: roster.divisionOf, leaveDatesByUserId };
}

async function teamRowsForWindow(
  cfg: PerfConfig,
  ctx: DigestContext,
  start: string,
  end: string
): Promise<TeamRow[]> {
  // Was an uncached direct read (twice per digest send) — now shares the
  // same issues_raw entry every other route reading this window uses.
  const { issues } = (await loadIssuesCached(cfg, start, end)).value;
  return buildTeamRows({
    cfg,
    allIssues: issues,
    jiraUsers: ctx.jiraUsers,
    startDate: start,
    endDate: end,
    leaveDatesByUserId: ctx.leaveDatesByUserId,
    divisionOf: ctx.divisionOf,
  });
}

/**
 * Build and post the digest right now, regardless of weekday/hour/week gates —
 * this is the Settings test button, not the weekly schedule. Every outcome,
 * including "not configured", is recorded to digest send history so the page
 * can say what happened without the operator reading server logs.
 */
export async function sendDigestNow(
  trigger: DigestSendLog["trigger"] = "manual"
): Promise<DigestSendLog> {
  const now = new Date();
  const at = now.toISOString();
  const week = weekIdJakarta(now);
  const record = (log: DigestSendLog) => recordDigestSend("kpi", week, now, log);

  const webhook = String((await getSetting<string>("performance.digest.webhook_url")) ?? "").trim();
  if (!webhook) {
    return record({
      at,
      ok: false,
      trigger,
      week,
      message: "No Google Chat webhook saved — paste one above and save first.",
    });
  }

  const cfg = await getPerfConfig();
  const window = jakartaWindow(now);
  try {
    const ctx = await loadDigestContext();
    const [thisRows, priorRows] = await Promise.all([
      teamRowsForWindow(cfg, ctx, window.start, window.end),
      teamRowsForWindow(cfg, ctx, window.priorStart, window.priorEnd),
    ]);
    const payload = buildDigestPayload({
      window,
      weekId: week,
      thisRows,
      priorRows,
      showNames: cfg.showAttentionSummary,
      lastSyncAt: (await getSetting<string>("performance.last_sync_at")) || null,
      appOrigin: appOrigin(),
      projectCap: cfg.digestProjectCap,
      projectNameCap: cfg.digestProjectNameCap,
    });
    const result = await postGoogleChatWebhook(webhook, payload);
    return record({
      at,
      ok: result.ok,
      trigger,
      week,
      status: result.status || undefined,
      message: result.ok ? `${result.message} ${payload.text}` : result.message,
    });
  } catch (error) {
    return record({
      at,
      ok: false,
      trigger,
      week,
      message: `Digest failed: ${describeError(error)}`,
    });
  }
}

export type DigestScheduledOutcome = {
  ran: boolean;
  reason: DigestDueReason | "sent" | "send_failed";
};

/**
 * Cron entry point: post the weekly digest when the weekday/hour/week gates
 * say it's due, via the same path as the manual test send. Called from
 * GET /api/cron/sync alongside the Jira and SCM schedulers, independently of
 * both — a digest failure here must not skip or be skipped by a sync.
 */
export async function runScheduledDigestIfDue(): Promise<DigestScheduledOutcome> {
  const now = new Date();
  const cfg: DigestScheduleConfig = {
    enabled: Boolean(await getSetting<boolean>("performance.digest.enabled")),
    webhookUrl: String((await getSetting<string>("performance.digest.webhook_url")) ?? "").trim(),
    weekday: Number(await getSetting<number>("performance.digest.weekday")) || 1,
    hour: Number(await getSetting<number>("performance.digest.hour")) || 0,
    lastSentWeek: String((await getSetting<string>(DIGEST_LAST_SENT_WEEK_KEY)) ?? ""),
  };

  const decision = digestDue(now, cfg);
  if (!decision.due) return { ran: false, reason: decision.reason };

  const log = await sendDigestNow("cron");
  // Only a confirmed post advances the week marker — a webhook failure must
  // leave last_sent_week untouched so the next tick retries.
  if (log.ok) await setSetting(DIGEST_LAST_SENT_WEEK_KEY, weekIdJakarta(now));
  return { ran: log.ok, reason: log.ok ? "sent" : "send_failed" };
}
