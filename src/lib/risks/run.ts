import { prisma } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { hasPermission } from "@/lib/permissions";
import { isYmd, type Ymd } from "@/lib/capacity/calc";
import { listSquads, type PlanningContext } from "@/lib/capacity/load";
import { forecastSquad, squadScope } from "@/lib/forecast/run";
import { todayStr } from "@/lib/performance/dates";
import { loadSprintList, loadSprintReport } from "@/lib/performance/sprintAnalytics/load";
import { buildDistribution, NO_SQUAD, weeklyTrend } from "@/lib/workload/distribution";
import { loadWorkloadSet } from "@/lib/workload/distributionLoad";
import { evaluateRisks, HIGH_PRIORITIES, parseRiskConfig, defaultRiskConfig, type RiskConfig, type RiskFinding, type RiskInputs, type SprintFacts } from "./engine";

// Phase 4D: builds each squad's inputs (from the viewer's visible data only) and evaluates the ENABLED rules. Runs only when someone explicitly asks:
// there is no schedule and no page-load evaluation.

export const RISK_CONFIG_KEY = "risks.config";

/** Stored configuration; anything unreadable falls back to ALL RULES OFF. */
export async function loadRiskConfig(): Promise<RiskConfig> {
  const parsed = parseRiskConfig(await getSetting<unknown>(RISK_CONFIG_KEY).catch(() => null));
  return parsed.ok ? parsed.config : defaultRiskConfig();
}

export async function saveRiskConfig(user: { id: number; role: string; extraPermissions: string | null }, raw: unknown): Promise<{ ok: true; config: RiskConfig } | { ok: false; status: 403 | 422; message: string }> {
  if (!hasPermission(user, "manage_settings")) return { ok: false, status: 403, message: "Forbidden." };
  const parsed = parseRiskConfig(raw);
  if (!parsed.ok) return { ok: false, status: 422, message: parsed.message };
  const before = await loadRiskConfig();
  await setSetting(RISK_CONFIG_KEY, parsed.config);
  await prisma.auditLog.create({ data: { userId: user.id, action: "risks.config_changed", category: "planning", resourceType: "risk_config", resourceId: RISK_CONFIG_KEY, beforeState: JSON.stringify(before), afterState: JSON.stringify(parsed.config) } });
  return { ok: true, config: parsed.config };
}

export async function evaluateSquads(ctx: PlanningContext, config: RiskConfig, asOf: Ymd = todayStr()): Promise<RiskFinding[]> {
  const enabled = (id: keyof RiskConfig["rules"]) => config.rules[id].enabled;
  if (!Object.values(config.rules).some((r) => r.enabled)) return []; // nothing is switched on: nothing is evaluated or read
  const [set, squads] = await Promise.all([loadWorkloadSet(ctx, { asOf, trendWeeks: 5 }), listSquads(ctx)]);
  const latest = await prisma.jiraIssue.aggregate({ where: { deletedAt: null, ...(ctx.visibleIds === null ? {} : { assigneeId: { in: ctx.visibleIds } }) }, _max: { updatedAt: true } });
  const dataAgeHours = latest._max.updatedAt ? Math.max(0, (Date.parse(`${asOf}T23:59:59Z`) - latest._max.updatedAt.getTime()) / 3_600_000) : null;
  const findings: RiskFinding[] = [];

  for (const squad of squads.filter((s) => s !== NO_SQUAD)) {
    const mine = set.issues.filter((i) => (i.squad ?? NO_SQUAD) === squad);
    const dist = buildDistribution(mine, { asOf, trendWeeks: 5 });
    const conc = dist.concentration.find((c) => c.squad === squad);
    const active = mine.filter((i) => !i.excluded && i.workflow !== "done");

    const sprints: SprintFacts[] = [];
    let forecast: RiskInputs["forecast"] = null;
    if (enabled("persistent_carry_over") || enabled("repeated_scope_increase") || enabled("capacity_shortfall")) {
      const scope = await squadScope(ctx, squad);
      const list = await loadSprintList(scope, {}, 60);
      if (enabled("persistent_carry_over") || enabled("repeated_scope_increase")) {
        for (const c of list.filter((s) => s.state === "closed" && s.completeAt).slice(0, 6)) {
          const r = await loadSprintReport(scope, {}, c.id, new Date(`${asOf}T12:00:00Z`));
          if (r) sprints.push({ id: c.id, name: c.name, endDate: (c.completeAt as string).slice(0, 10), committedPoints: r.committed.points, carryOverPoints: r.carryOver.points, addedPoints: r.addedAfterStart.points, evidence: r.completionRate.evidence });
        }
      }
      if (enabled("capacity_shortfall")) {
        const next = list.filter((s) => (s.state === "active" || s.state === "future") && s.startAt).sort((a, b) => (a.startAt as string).localeCompare(b.startAt as string))[0];
        if (next) {
          const f = await forecastSquad(ctx, { squad, sprintId: next.id, asOf });
          forecast = f.baseline ? { status: f.baseline.status, outlook: f.baseline.outlook, sprintName: next.name, reasons: f.baseline.reasons } : { status: "insufficient_data", outlook: null, sprintName: next.name, reasons: [f.message ?? "No forecast."] };
        }
      }
    }
    const high = mine.filter((i) => i.priority && HIGH_PRIORITIES.includes(i.priority.trim().toLowerCase()));
    const inputs: RiskInputs = {
      asOf, squad, seesUnassigned: ctx.visibleIds === null,
      wip: { issues: conc?.wipIssues ?? 0, assignees: conc?.assignees ?? 0, topSharePct: conc?.topSharePct ?? null },
      active: active.map((i) => ({ key: i.key, priority: i.priority, assigneeId: i.assigneeId, created: i.created, resolved: i.resolved, workflow: i.workflow, blocked: i.blocked })),
      blockedSignal: set.blockedSignal,
      highPriorityOpen: weeklyTrend(high, asOf, 5).points.map((p) => p.openAtEnd),
      sprints, forecast, dataAgeHours, issuesInScope: mine.length,
    };
    findings.push(...evaluateRisks(inputs, config));
  }
  return findings;
}

export const asOfOrToday = (v: unknown): Ymd => (isYmd(v) ? v : todayStr());
