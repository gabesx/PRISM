import type { User } from "@prisma/client";
import { getSetting } from "@/lib/settings";
import { loadActorContext } from "@/lib/performance/actor";
import { todayStr } from "@/lib/performance/dates";
import { loadTeamRowsCached, rollupBy, summarize, type TeamRow } from "@/lib/performance/team";
import { loadQualityCount, loadSourceReports, type SourceReport } from "@/lib/performance/dataHealthLoad";
import {
  RULES,
  UNSUPPORTED_RULES,
  comparisonWindows,
  dedupe,
  evaluateChange,
  evaluateLevel,
  insufficient,
  readConfig,
  summarizeAlerts,
  withLifecycle,
  type AlertConfig,
  type AlertEvaluation,
  type AlertSummary,
  type Observation,
  type Period,
  type RuleId,
  type Scope,
} from "./engine";

// Loads the canonical figures and hands them to the pure engine. It adds no KPI formula of its own: completion and carry-over come
// from summarize() and rollupBy() over the same cached team rows the Team Performance page uses, and source state from Data Health.
// It reads only the local database and makes no Jira, GitHub or Confluence request.

export const ALERTS_SETTING_KEY = "alerts.config";
/** A group smaller than this is not reported on its own: with one or two people a squad figure is a statement about individuals. */
export const MIN_GROUP_MEMBERS = 3;

export type AlertsResult = {
  enabled: boolean;
  evaluatedAt: string;
  windowDays: number;
  lagDays: number;
  periods: { current: Period; previous: Period; before: Period } | null;
  /** Whether the figures cover everyone, or only the people this user is allowed to see. */
  scopeNote: string | null;
  evaluations: AlertEvaluation[];
  summary: AlertSummary;
  unsupported: { id: string; title: string; reason: string }[];
};

const empty: AlertSummary = { active: 0, critical: 0, warning: 0, noLongerBreached: 0, notEvaluated: 0, highest: null };

type Rows = TeamRow[];
const sampleOf = (rows: Rows) => rows.reduce((s, r) => s + r.total_task, 0);

function sourceFreshness(sources: SourceReport[], key: "jira" | "github" | "confluence"): AlertEvaluation["dataFreshness"] {
  const state = sources.find((s) => s.key === key)?.state;
  return state === "healthy" || state === "stale" || state === "failed" ? state : "unknown";
}

type Ctx = Awaited<ReturnType<typeof loadActorContext>>;

async function rowsFor(ctx: Ctx, period: Period): Promise<Rows> {
  const build = await loadTeamRowsCached(ctx.cfg, {
    startDate: period.start,
    endDate: period.end,
    candidates: ctx.jiraUsers,
    divisionOf: ctx.roster.divisionOf,
  });
  const all = build.value.rows;
  return ctx.visibleIds === null ? all : all.filter((r) => ctx.visibleIds!.includes(r.user_id));
}

export async function evaluateAlerts(user: User, now = new Date()): Promise<AlertsResult> {
  const config: AlertConfig = readConfig(await getSetting(ALERTS_SETTING_KEY));
  const base: AlertsResult = {
    enabled: config.enabled,
    evaluatedAt: now.toISOString(),
    windowDays: config.windowDays,
    lagDays: config.lagDays,
    periods: null,
    scopeNote: null,
    evaluations: [],
    summary: empty,
    unsupported: UNSUPPORTED_RULES,
  };
  if (!config.enabled) return base;

  const isAdmin = user.role === "admin";
  const ctx = await loadActorContext(user);
  const unrestricted = ctx.visibleIds === null;
  const wantsFailures = config.rules.sync_failures.enabled;
  const sources = await loadSourceReports(now, wantsFailures);
  const jiraState = sourceFreshness(sources, "jira");
  const today = todayStr();
  const [w0, w1, w2] = comparisonWindows(today, config.windowDays, config.lagDays);
  const out: AlertEvaluation[] = [];
  const allowed = (id: RuleId) => config.rules[id].enabled && (isAdmin || !RULES[id].adminOnly);

  // ----- performance rules: current vs previous period, and previous vs the one before for recovery -----
  const needLagged = allowed("team_completion_decline") || allowed("squad_completion_decline") || allowed("carry_over_increase");
  if (needLagged) {
    const [r0, r1, r2] = await Promise.all([rowsFor(ctx, w0), rowsFor(ctx, w1), rowsFor(ctx, w2)]);
    const orgObs = (rows: Rows, pick: (s: ReturnType<typeof summarize>) => number): Observation =>
      rows.length === 0 ? { value: null, sample: 0, members: 0 } : { value: pick(summarize(rows)), sample: sampleOf(rows), members: rows.length };
    const squadMap = (rows: Rows) => new Map(rollupBy(rows, "squad").filter((r) => r.key !== "Unassigned").map((r) => [r.key, r]));
    const sq = [squadMap(r0), squadMap(r1), squadMap(r2)];
    const squadObs = (m: ReturnType<typeof squadMap>, key: string, pick: "completion_rate" | "carry_over_rate"): Observation => {
      const row = m.get(key);
      return row ? { value: row[pick], sample: row.total_task, members: row.member_count } : { value: null, sample: 0, members: 0 };
    };
    const small = (...o: Observation[]) => o.some((x) => (x.members ?? 0) < MIN_GROUP_MEMBERS);

    const change = (ruleId: RuleId, scope: Scope, series: [Observation, Observation, Observation], freshness: AlertEvaluation["dataFreshness"], link: string, groupGuard: boolean) => {
      const def = RULES[ruleId];
      const cfg = config.rules[ruleId];
      const at = (cur: Observation, prev: Observation, curP: Period, prevP: Period) => {
        const common = { def, cfg, scope, now, freshness, link };
        if (groupGuard && small(cur, prev) && cur.value !== null && prev.value !== null) {
          return insufficient(common, `the group has fewer than ${MIN_GROUP_MEMBERS} members in one of the periods, so a figure would describe individuals`, { currentPeriod: curP, previousPeriod: prevP });
        }
        return evaluateChange({ ...common, current: { ...cur, period: curP }, previous: { ...prev, period: prevP }, history: [
          { period: w2, value: series[2].value }, { period: w1, value: series[1].value }, { period: w0, value: series[0].value },
        ] });
      };
      const now0 = at(series[0], series[1], w0, w1);
      const earlier = at(series[1], series[2], w1, w2);
      out.push(withLifecycle(now0, earlier));
    };

    // Organisation level reads everyone, so only an account that can see everyone gets it.
    if (unrestricted && allowed("team_completion_decline")) {
      const pick = (s: ReturnType<typeof summarize>) => s.team_completion_rate;
      change("team_completion_decline", { type: "organization", id: "all", label: "Organisation" }, [orgObs(r0, pick), orgObs(r1, pick), orgObs(r2, pick)], jiraState, "/performance", false);
    }
    if (unrestricted && isAdmin && allowed("carry_over_increase")) {
      // The organisation carry-over is an administrator-only figure elsewhere in the app, so it stays one here.
      const pick = (s: ReturnType<typeof summarize>) => s.avg_carry_over_rate;
      change("carry_over_increase", { type: "organization", id: "all", label: "Organisation" }, [orgObs(r0, pick), orgObs(r1, pick), orgObs(r2, pick)], jiraState, "/performance", false);
    }
    const squadKeys = [...new Set([...sq[0].keys(), ...sq[1].keys()])].sort((a, b) => a.localeCompare(b));
    for (const key of squadKeys) {
      const scope: Scope = { type: "squad", id: key, label: key };
      if (allowed("squad_completion_decline")) {
        change("squad_completion_decline", scope, [squadObs(sq[0], key, "completion_rate"), squadObs(sq[1], key, "completion_rate"), squadObs(sq[2], key, "completion_rate")], jiraState, "/performance", true);
      }
      if (allowed("carry_over_increase")) {
        change("carry_over_increase", scope, [squadObs(sq[0], key, "carry_over_rate"), squadObs(sq[1], key, "carry_over_rate"), squadObs(sq[2], key, "carry_over_rate")], jiraState, "/performance", true);
      }
    }
  }

  // ----- workload: the share of a squad's members over capacity in the latest period (administrators only) -----
  if (allowed("workload_over_utilized_share")) {
    const [cur, prev] = comparisonWindows(today, config.windowDays, 0);
    const [a, b] = await Promise.all([rowsFor(ctx, cur), rowsFor(ctx, prev)]);
    const share = (rows: Rows) => {
      const known = rows.filter((r) => r.utilization_status !== "UNKNOWN");
      return { value: known.length ? Math.round((known.filter((r) => r.utilization_status === "OVER_UTILIZED").length / known.length) * 1000) / 10 : null, sample: known.length };
    };
    const bySquad = (rows: Rows) => {
      const groups = new Map<string, Rows>();
      for (const r of rows) {
        const k = (r.squad ?? "").trim();
        if (!k) continue;
        (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
      }
      return groups;
    };
    const ga = bySquad(a);
    const gb = bySquad(b);
    const def = RULES.workload_over_utilized_share;
    const cfg = config.rules.workload_over_utilized_share;
    for (const key of [...ga.keys()].sort((x, y) => x.localeCompare(y))) {
      const scope: Scope = { type: "squad", id: key, label: key };
      const common = { def, cfg, scope, now, freshness: jiraState, link: "/performance/workload" };
      const describe = (v: number) => `${v}% of the squad's members are over capacity`;
      const mk = (rows: Rows, period: Period) => {
        const s = share(rows);
        if (rows.length < MIN_GROUP_MEMBERS) return insufficient(common, `the squad has fewer than ${MIN_GROUP_MEMBERS} members, so a figure would describe individuals`, { currentPeriod: period });
        if (jiraState !== "healthy") return insufficient(common, `the data behind it is ${jiraState === "unknown" ? "of unknown freshness" : jiraState} (see Data Health)`, { currentPeriod: period });
        return evaluateLevel({ ...common, value: s.value, sample: s.sample, period, describe });
      };
      out.push(withLifecycle(mk(ga.get(key)!, cur), gb.has(key) ? mk(gb.get(key)!, prev) : null));
    }
  }

  // ----- data reliability: Data Health's own figures against a limit -----
  const link = "/settings/data-health";
  for (const s of sources) {
    const scope: Scope = { type: "source", id: s.key, label: s.label };
    const freshness = sourceFreshness(sources, s.key);
    if (allowed("source_freshness") && s.configured) {
      const def = RULES.source_freshness;
      const common = { def, cfg: config.rules.source_freshness, scope, now, freshness, link };
      if (s.schedule.intervalMs === null) out.push(insufficient(common, "no expected sync interval is set for this source"));
      else if (s.ageMs === null) out.push(insufficient(common, "no successful sync has been recorded yet"));
      else {
        const ratio = Math.round((s.ageMs / s.schedule.intervalMs) * 100) / 100;
        const hours = Math.round(s.ageMs / 3_600_000);
        out.push(evaluateLevel({ ...common, value: ratio, describe: (v) => `${s.label} last synced ${hours} h ago, ${v} times its expected interval (${s.schedule.label})` }));
      }
    }
    if (allowed("sync_failures") && s.configured) {
      const common = { def: RULES.sync_failures, cfg: config.rules.sync_failures, scope, now, freshness, link };
      if (s.consecutiveFailures === null) out.push(insufficient(common, "this source does not record failed attempts"));
      else out.push(evaluateLevel({ ...common, value: s.consecutiveFailures, describe: (v) => `${v} ${s.label} sync attempt${v === 1 ? "" : "s"} in a row failed` }));
    }
  }
  const counts: [RuleId, string][] = [["unmapped_squad_issues", "issues_assignee_no_squad"], ["unmatched_active_users", "users_not_on_roster"]];
  for (const [ruleId, check] of counts) {
    if (!allowed(ruleId)) continue;
    const def = RULES[ruleId];
    const common = { def, cfg: config.rules[ruleId], scope: { type: "organization" as const, id: "all", label: "Organisation" }, now, freshness: jiraState, link };
    let value: number | null = null;
    try {
      value = await loadQualityCount(check, { visibleIds: ctx.visibleIds });
    } catch (err) {
      console.warn(`Alert rule ${ruleId}: could not read ${check}:`, err);
    }
    out.push(
      value === null
        ? insufficient(common, "the count could not be read")
        : evaluateLevel({ ...common, value, describe: (v) => `${v.toLocaleString("en-GB")} ${def.kpi === "issues_assignee_no_squad" ? "recent issues have an assignee with no squad" : "recently active users are not on the roster"}` })
    );
  }

  const evaluations = dedupe(out).sort(rank);
  return {
    ...base,
    periods: needLagged ? { current: w0, previous: w1, before: w2 } : null,
    scopeNote: unrestricted ? null : "Figures cover only the people your performance visibility allows, so a squad you only partly see is judged on the part you see.",
    evaluations,
    summary: summarizeAlerts(evaluations),
  };
}

const LIFECYCLE_ORDER = { active: 0, no_longer_breached: 1, clear: 2, unknown: 3 } as const;
function rank(a: AlertEvaluation, b: AlertEvaluation): number {
  const l = LIFECYCLE_ORDER[a.lifecycle] - LIFECYCLE_ORDER[b.lifecycle];
  if (l) return l;
  if (a.severity !== b.severity) return a.severity === "critical" ? -1 : 1;
  const m = Math.abs(b.absoluteChange ?? 0) - Math.abs(a.absoluteChange ?? 0);
  return m || a.title.localeCompare(b.title) || a.scope.label.localeCompare(b.scope.label);
}

// ----- short-lived sharing, so the dashboard banner and the Alert Center do not each rebuild -----
const TTL_MS = 60_000;
const memo = new Map<number, { at: number; configKey: string; value: Promise<AlertsResult> }>();

export function resetAlertsCache() {
  memo.clear();
}

/**
 * The evaluation shared for a minute per user (the entry is keyed by user id, so it can only ever be served back to the same account). The expensive part (the team rows) is already cached for hours underneath; this only
 * avoids re-aggregating them for every banner. A failure is not kept, and callers must treat a failure as "unavailable".
 */
export async function evaluateAlertsShared(user: User): Promise<AlertsResult> {
  // What a result depends on besides the user: the configuration, and the user's role and visibility scope. If an administrator
  // narrows someone's scope or changes their role, the old result stops matching within the same request, not a minute later.
  const configKey = JSON.stringify([
    (await getSetting(ALERTS_SETTING_KEY)) ?? null,
    user.role,
    user.performanceRolesScope,
    user.performanceTribesScope,
    user.performanceJiraUserIdsScope,
  ]);
  const hit = memo.get(user.id);
  const t = Date.now();
  if (hit && hit.configKey === configKey && t - hit.at < TTL_MS) return hit.value;
  const value = evaluateAlerts(user, new Date(t));
  memo.set(user.id, { at: t, configKey, value });
  value.catch(() => {
    if (memo.get(user.id)?.value === value) memo.delete(user.id);
  });
  return value;
}
