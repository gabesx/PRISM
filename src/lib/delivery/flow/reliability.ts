import { prisma } from "@/lib/db";
import { classifyEnvironment } from "../environments";
import { repoWhere, showAuthor, type DeliveryScope } from "../scope";
import { hoursBetween, median, percentile, type Coverage, type Dataset, DATASETS, type Measured, ok, unknown } from "../types";
import { aggregateByRepository, aggregateFlow, filterChanges, paginate, sortChanges, type Change, type StageName, type StageStatus } from "./link";
import { COHORT_CAP, loadFlow, type FlowLoad } from "./load";

// Everything the Reliability page shows besides the rules: flow overview, deployment timeline, weekly reliability trends, incident association
// table, recovery history and source freshness. Aggregates need only delivery.view; rows that name PRs, deployments or incidents are "evidence" and
// are included only with delivery.view_evidence. Visibility is applied in every query; hidden repositories contribute nothing anywhere.

const DAY = 86_400_000;
const r2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);
export type Range = { from: Date; to: Date };

// ---------- pure: weekly trends ----------

export const weekStart = (d: Date): Date => {
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
};
/** Monday-based week starts that cover [from, to). */
export function weekStarts(range: Range): Date[] {
  const out: Date[] = [];
  for (let w = weekStart(range.from); w < range.to; w = new Date(w.getTime() + 7 * DAY)) out.push(w);
  return out;
}

export type TrendDeployment = { at: Date; terminal: "success" | "failure" | "error" | null; qualifyingIncident: boolean };
export type TrendIncident = { openedAt: Date; resolvedAt: Date | null };
export type TrendBucket = {
  weekStart: string;
  cfr: Measured<{ ratePct: number; failed: number; total: number }>;
  recovery: Measured<{ medianHours: number; resolved: number; censored: number }> | { status: "unknown"; reason: string; censored: number };
};
export type TrendInput = {
  range: Range;
  /** Production deployments of repositories that have deployment AND incident coverage. */
  deployments: TrendDeployment[];
  /** null = every repository lacks the dataset (the reason). */
  cfrUnavailable: string | null;
  incidents: TrendIncident[];
  recoveryUnavailable: string | null;
};

export function buildTrends(i: TrendInput): TrendBucket[] {
  return weekStarts(i.range).map((w) => {
    const end = new Date(w.getTime() + 7 * DAY);
    const inW = (d: Date) => d >= w && d < end && d >= i.range.from && d < i.range.to;
    let cfr: TrendBucket["cfr"];
    if (i.cfrUnavailable) cfr = unknown(i.cfrUnavailable);
    else {
      const t = i.deployments.filter((d) => inW(d.at) && d.terminal !== null);
      cfr = t.length === 0 ? unknown("No production deployment with a terminal status this week.") : ok({ ratePct: r2((t.filter((d) => d.terminal !== "success" || d.qualifyingIncident).length / t.length) * 100) as number, failed: t.filter((d) => d.terminal !== "success" || d.qualifyingIncident).length, total: t.length });
    }
    const opened = i.incidents.filter((x) => inW(x.openedAt));
    const done = opened.map((x) => hoursBetween(x.openedAt, x.resolvedAt)).filter((h): h is number => h !== null);
    const censored = opened.filter((x) => !x.resolvedAt).length;
    const recovery: TrendBucket["recovery"] = i.recoveryUnavailable ? { status: "unknown", reason: i.recoveryUnavailable, censored: 0 } : done.length === 0 ? { status: "unknown", reason: opened.length ? "Every incident opened this week is still unresolved (censored); recovery time is not zero." : "No incident opened this week.", censored } : ok({ medianHours: r2(median(done)) as number, resolved: done.length, censored });
    return { weekStart: w.toISOString().slice(0, 10), cfr, recovery };
  });
}

// ---------- DB: timeline, incidents, freshness ----------

export type TimelineRow = { id: number; repository: string; environment: string; service: string | null; sha: string; createdAt: string; latestStatus: string | null; firstSuccessAt: string | null; terminal: string | null; qualifyingIncidents: number; candidateIncidents: number; rollbackOf: string | null };
export type TimelineSummary = { production: number; success: number; failed: number; noTerminalStatus: number; excluded: { nonProduction: number; unclassified: number }; truncated: boolean };

export async function loadTimeline(scope: DeliveryScope, flow: FlowLoad, range: Range, page: number, pageSize: number, withRows: boolean) {
  const ids = flow.repositories.map((r) => r.id);
  const empty = { summary: { production: 0, success: 0, failed: 0, noTerminalStatus: 0, excluded: { nonProduction: 0, unclassified: 0 }, truncated: false } as TimelineSummary, rows: [] as TimelineRow[], total: 0, page, pageSize, trendDeployments: [] as (TrendDeployment & { repositoryId: number })[] };
  if (ids.length === 0) return empty;
  const names = new Map(flow.repositories.map((r) => [r.id, r.fullName]));
  const rows = await prisma.deliveryDeployment.findMany({
    where: { ...repoWhere(scope), repositoryId: { in: ids }, createdAtSrc: { gte: range.from, lt: range.to } },
    orderBy: [{ createdAtSrc: "desc" }, { id: "desc" }], take: COHORT_CAP + 1,
    select: { id: true, repositoryId: true, environmentRaw: true, service: true, sha: true, createdAtSrc: true, rollbackOfExternalId: true, statuses: { select: { state: true, occurredAt: true } }, incidents: { select: { qualifying: true } } },
  });
  const truncated = rows.length > COHORT_CAP;
  const summary: TimelineSummary = { production: 0, success: 0, failed: 0, noTerminalStatus: 0, excluded: { nonProduction: 0, unclassified: 0 }, truncated };
  const out: TimelineRow[] = [];
  const trend: (TrendDeployment & { repositoryId: number })[] = [];
  for (const d of rows.slice(0, COHORT_CAP)) {
    const cls = classifyEnvironment(d.environmentRaw, flow.env);
    if (cls === "non_production") { summary.excluded.nonProduction++; continue; }
    if (cls === "unknown") { summary.excluded.unclassified++; continue; }
    const st = [...d.statuses].sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
    const terminal = st.find((s) => ["success", "failure", "error"].includes(s.state))?.state ?? null;
    const firstSuccess = d.statuses.filter((s) => s.state === "success").sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())[0]?.occurredAt ?? null;
    const qualifying = d.incidents.filter((i) => i.qualifying).length;
    summary.production++;
    if (terminal === null) summary.noTerminalStatus++;
    else if (terminal === "success" && qualifying === 0) summary.success++;
    else summary.failed++;
    trend.push({ repositoryId: d.repositoryId, at: d.createdAtSrc, terminal: terminal as TrendDeployment["terminal"], qualifyingIncident: qualifying > 0 });
    out.push({ id: d.id, repository: names.get(d.repositoryId) ?? "", environment: d.environmentRaw, service: d.service, sha: d.sha.slice(0, 12), createdAt: d.createdAtSrc.toISOString(), latestStatus: st[0]?.state ?? null, firstSuccessAt: firstSuccess?.toISOString() ?? null, terminal, qualifyingIncidents: qualifying, candidateIncidents: d.incidents.length - qualifying, rollbackOf: d.rollbackOfExternalId });
  }
  const p = paginate(out, page, pageSize);
  return { summary, rows: withRows ? p.rows : [], total: p.total, page, pageSize, trendDeployments: trend };
}

export type IncidentRow = {
  id: number; ref: string; title: string | null; severity: string | null; status: string; openedAt: string; resolvedAt: string | null;
  recoveryHours: number | null; censored: boolean;
  links: { deploymentId: number; repository: string; evidence: string; qualifying: boolean; label: "qualifying" | "candidate" }[];
};

/** Incidents opened in the range that belong to a visible repository (own repository id or a link to a visible deployment). Unrestricted viewers also see unattributed ones (unless a single repository is selected). */
export async function loadIncidents(scope: DeliveryScope, flow: FlowLoad, range: Range, repositoryFiltered = false) {
  const ids = flow.repositories.map((r) => r.id);
  const names = new Map(flow.repositories.map((r) => [r.id, r.fullName]));
  const unrestricted = scope.repositoryIds === null && !repositoryFiltered;
  const rows = await prisma.deliveryIncident.findMany({
    where: { openedAt: { gte: range.from, lt: range.to }, OR: [{ repositoryId: { in: ids } }, { deployments: { some: { deployment: { repositoryId: { in: ids } } } } }, ...(unrestricted ? [{ repositoryId: null, deployments: { none: {} } }] : [])] },
    orderBy: [{ openedAt: "desc" }, { id: "desc" }], take: COHORT_CAP,
    select: { id: true, source: true, externalId: true, title: true, severity: true, status: true, openedAt: true, resolvedAt: true, repositoryId: true, deployments: { select: { evidence: true, qualifying: true, deployment: { select: { id: true, repositoryId: true } } } } },
  });
  const list: IncidentRow[] = rows.map((i) => ({
    id: i.id, ref: `${i.source}/${i.externalId}`, title: i.title, severity: i.severity, status: i.status, openedAt: i.openedAt.toISOString(), resolvedAt: i.resolvedAt?.toISOString() ?? null,
    recoveryHours: r2(hoursBetween(i.openedAt, i.resolvedAt)), censored: !i.resolvedAt,
    links: i.deployments.filter((l) => names.has(l.deployment.repositoryId)).map((l) => ({ deploymentId: l.deployment.id, repository: names.get(l.deployment.repositoryId) as string, evidence: l.evidence, qualifying: l.qualifying, label: l.qualifying ? ("qualifying" as const) : ("candidate" as const) })).sort((a, b) => a.deploymentId - b.deploymentId),
  }));
  return { list, truncated: rows.length >= COHORT_CAP };
}

export function recoverySummary(list: IncidentRow[]) {
  const h = list.map((i) => i.recoveryHours).filter((x): x is number => x !== null);
  return { resolved: h.length, censored: list.filter((i) => i.censored).length, medianHours: r2(median(h)), p90Hours: r2(percentile(h, 90)), unknownReason: h.length === 0 ? (list.length ? "Every incident in the period is unresolved (censored); recovery time is not zero." : "No incident records were found for this period. That is not evidence that none happened when no incident source is connected.") : null };
}

export type FreshnessRow = { dataset: Dataset; repositories: number; complete: number; partial: number; failed: number; unavailable: number; none: number; oldestSuccessAt: string | null; newestSuccessAt: string | null };
export function sourceFreshness(flow: FlowLoad): FreshnessRow[] {
  return DATASETS.map((d) => {
    const covs: (Coverage | undefined)[] = flow.repositories.map((r) => (d === "incidents" ? flow.incidentCov.get(r.id) : flow.coverage.get(r.id)?.get(d)));
    const count = (s: Coverage["status"]) => covs.filter((c) => (c?.status ?? "none") === s).length;
    const times = covs.map((c) => c?.lastSuccessAt).filter((t): t is Date => !!t).sort((a, b) => a.getTime() - b.getTime());
    return { dataset: d, repositories: covs.length, complete: count("complete"), partial: count("partial"), failed: count("failed"), unavailable: count("unavailable"), none: count("none"), oldestSuccessAt: times[0]?.toISOString() ?? null, newestSuccessAt: times[times.length - 1]?.toISOString() ?? null };
  });
}

// ---------- flow payloads ----------

export type EvidenceRow = Omit<Change, "authorHandle"> & { author: string | null };
export const toEvidenceRow = (scope: DeliveryScope, c: Change): EvidenceRow => {
  const { authorHandle, ...rest } = c;
  return { ...rest, author: showAuthor(scope, authorHandle) };
};

export function flowOverview(flow: FlowLoad) {
  const overall = aggregateFlow(flow.changes);
  return {
    cohort: "Pull requests opened in the period",
    truncated: flow.truncated,
    productionConfigured: flow.productionConfigured,
    overall,
    byRepository: aggregateByRepository(flow.changes),
    unavailable: {
      incidents: flow.repositories.length > 0 && flow.repositories.every((r) => !flow.availability.get(r.id)?.incidents.ok) ? "No incident source is connected: change failure rate and recovery time are Unknown." : null,
      deployments: !flow.productionConfigured ? "No production environment is configured: deployment stages and merge to production time are Unknown." : flow.repositories.length > 0 && flow.repositories.every((r) => !flow.availability.get(r.id)?.deployments.ok) ? "No deployment data has been fetched: deployment stages are Unknown." : null,
      pipelines: flow.repositories.length > 0 && flow.repositories.every((r) => !flow.availability.get(r.id)?.pipelines.ok) ? "No pipeline data has been fetched: CI stages are Unknown." : null,
    },
  };
}

export async function flowDrilldown(scope: DeliveryScope, o: { from: Date; to: Date; repositoryId: number | null; stage?: StageName; status?: StageStatus; page: number; pageSize: number }) {
  const flow = await loadFlow(scope, { from: o.from, to: o.to, cohort: "created", repositoryId: o.repositoryId });
  const rows = sortChanges(filterChanges(flow.changes, { stage: o.stage, status: o.status }));
  const p = paginate(rows, o.page, o.pageSize);
  return { rows: p.rows.map((c) => toEvidenceRow(scope, c)), total: p.total, page: p.page, pageSize: p.pageSize, truncated: flow.truncated };
}

export async function loadReliability(scope: DeliveryScope, o: { from: Date; to: Date; repositoryId: number | null; dPage: number; iPage: number; pageSize: number; evidence: boolean }, now = new Date()) {
  const range = { from: o.from, to: o.to };
  const flow = await loadFlow(scope, { ...range, cohort: "created", repositoryId: o.repositoryId }, now);
  const timeline = await loadTimeline(scope, flow, range, o.dPage, o.pageSize, o.evidence);
  const incidents = await loadIncidents(scope, flow, range, o.repositoryId !== null);
  const eligible = new Set(flow.repositories.filter((r) => flow.availability.get(r.id)?.deployments.ok && flow.availability.get(r.id)?.incidents.ok).map((r) => r.id));
  const anyIncidentCov = flow.repositories.some((r) => flow.availability.get(r.id)?.incidents.ok);
  const noIncidents = "No incident source is connected: change failure rate and recovery time are Unknown.";
  const cfrUnavailable = !flow.productionConfigured ? "No production environment is configured." : flow.repositories.length === 0 ? "No repository is visible." : eligible.size === 0 ? (anyIncidentCov ? "No repository has both deployment and incident coverage." : noIncidents) : null;
  const overview = flowOverview(flow);
  const trends = buildTrends({
    range, cfrUnavailable, recoveryUnavailable: anyIncidentCov ? null : noIncidents,
    deployments: timeline.trendDeployments.filter((d) => eligible.has(d.repositoryId)),
    incidents: incidents.list.map((i) => ({ openedAt: new Date(i.openedAt), resolvedAt: i.resolvedAt ? new Date(i.resolvedAt) : null })),
  });
  const ip = paginate(incidents.list, o.iPage, o.pageSize);
  const rs = recoverySummary(incidents.list);
  return {
    range: { from: o.from.toISOString().slice(0, 10), to: new Date(o.to.getTime() - DAY).toISOString().slice(0, 10) },
    repositories: flow.repositories.map((r) => ({ id: r.id, fullName: r.fullName })),
    environments: { productionConfigured: flow.productionConfigured, production: flow.env.production },
    flow: overview,
    leadTime: overview.overall.leadTime,
    deployments: { summary: timeline.summary, rows: timeline.rows, total: timeline.total, page: timeline.page, pageSize: timeline.pageSize },
    trends,
    incidents: { total: ip.total, page: ip.page, pageSize: ip.pageSize, truncated: incidents.truncated, rows: o.evidence ? ip.rows : [], coverageMissing: anyIncidentCov ? null : noIncidents },
    recovery: { ...rs, history: o.evidence ? incidents.list.slice(0, 50).map((i) => ({ ref: i.ref, openedAt: i.openedAt, resolvedAt: i.resolvedAt, hours: i.recoveryHours, censored: i.censored })) : [] },
    freshness: sourceFreshness(flow),
    evidenceHidden: !o.evidence,
  };
}
