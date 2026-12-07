import { prisma } from "@/lib/db";
import { can, deliveryEnabled } from "../access";
import { classifyEnvironment, type EnvironmentConfig } from "../environments";
import { repoWhere, todayYmd, type DeliveryScope } from "../scope";
import { DATASETS, type Dataset, type EnvClass } from "../types";
import type { User } from "@prisma/client";
import { PROVIDER_MATRIX, incidentSourceConnected } from "./matrix";
import { incidentVisibleWhere, knownSquads, readEnvironmentConfig } from "./store";
import { dateYmd } from "./validate";

// Read path for the Delivery Sources screen. Visibility is applied in every query (repoWhere / incidentVisibleWhere): a restricted viewer's
// lists, counts and totals are computed after scoping, so nothing about hidden repositories or incidents leaks.

const DAY = 86_400_000;
const SEEN_LIMIT = 100;

export type CoverageCell = { dataset: Dataset; status: "complete" | "partial" | "failed" | "unavailable" | "none"; coveredFrom: string | null; coveredTo: string | null; lastSuccessAt: string | null; lastAttemptAt: string | null; itemCount: number; note: string | null; staleHours: number | null };
export type MappingBrief = { id: number; squad: string; effectiveFrom: string; effectiveTo: string | null };

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const noneCell = (dataset: Dataset): CoverageCell => ({ dataset, status: "none", coveredFrom: null, coveredTo: null, lastSuccessAt: null, lastAttemptAt: null, itemCount: 0, note: "Never fetched: coverage is Unknown, not empty.", staleHours: null });

export async function seenEnvironments(scope: DeliveryScope, cfg: EnvironmentConfig) {
  const rows = await prisma.deliveryDeployment.groupBy({ by: ["environmentRaw"], where: repoWhere(scope), _count: { _all: true }, orderBy: [{ _count: { environmentRaw: "desc" } }, { environmentRaw: "asc" }], take: SEEN_LIMIT + 1 });
  return {
    names: rows.slice(0, SEEN_LIMIT).map((r) => ({ name: r.environmentRaw, deployments: r._count._all, classification: classifyEnvironment(r.environmentRaw, cfg) as EnvClass })),
    truncated: rows.length > SEEN_LIMIT,
  };
}

export async function loadSources(user: User, scope: DeliveryScope, q: { page: number; pageSize: number; search: string | null }, now = new Date()) {
  const day = new Date(`${todayYmd(now)}T00:00:00.000Z`);
  const active = { effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] };
  const where = { ...repoWhere(scope, "id"), ...(q.search ? { fullName: { contains: q.search, mode: "insensitive" as const } } : {}) };
  const [total, repos, cfg, ingestionEnabled, squads, totalVisible, unmapped] = await Promise.all([
    prisma.scmRepository.count({ where }),
    prisma.scmRepository.findMany({ where, orderBy: [{ fullName: "asc" }, { id: "asc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: { id: true, fullName: true, provider: true, isArchived: true } }),
    readEnvironmentConfig(),
    deliveryEnabled("ingestion"),
    knownSquads(),
    prisma.scmRepository.count({ where: repoWhere(scope, "id") }),
    prisma.scmRepository.count({ where: { ...repoWhere(scope, "id"), deliveryMappings: { none: active } } }),
  ]);
  const ids = repos.map((r) => r.id);
  const [maps, cov, srcCov, seen] = await Promise.all([
    ids.length ? prisma.deliveryRepoMapping.findMany({ where: { repositoryId: { in: ids }, OR: [active, { effectiveFrom: { gt: day } }] }, orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }] }) : [],
    ids.length ? prisma.deliverySourceCoverage.findMany({ where: { scopeKey: { in: ids.map((i) => `repo:${i}`) } } }) : [],
    scope.restricted ? [] : prisma.deliverySourceCoverage.findMany({ where: { scopeKey: { startsWith: "source:" } }, orderBy: [{ scopeKey: "asc" }, { dataset: "asc" }], take: 50 }),
    seenEnvironments(scope, cfg),
  ]);
  const visibleSquad = (s: string) => scope.squads === null || scope.squads.includes(s);
  const cell = (r: (typeof cov)[number]): CoverageCell => ({
    dataset: r.dataset as Dataset, status: r.status as CoverageCell["status"], coveredFrom: iso(r.coveredFrom), coveredTo: iso(r.coveredTo), lastSuccessAt: iso(r.lastSuccessAt), lastAttemptAt: iso(r.lastAttemptAt), itemCount: r.itemCount, note: r.note,
    staleHours: r.lastSuccessAt ? Math.max(0, (now.getTime() - r.lastSuccessAt.getTime()) / 3_600_000) : null,
  });
  const brief = (m: (typeof maps)[number]): MappingBrief => ({ id: m.id, squad: m.squad, effectiveFrom: dateYmd(m.effectiveFrom), effectiveTo: m.effectiveTo ? dateYmd(m.effectiveTo) : null });
  return {
    repositories: repos.map((r) => {
      const mine = maps.filter((m) => m.repositoryId === r.id && visibleSquad(m.squad));
      const current = mine.find((m) => m.effectiveFrom <= day && (!m.effectiveTo || m.effectiveTo >= day));
      const upcoming = mine.find((m) => m.effectiveFrom > day);
      const rc = cov.filter((c) => c.scopeKey === `repo:${r.id}`);
      return {
        id: r.id, fullName: r.fullName, provider: r.provider, archived: r.isArchived,
        squad: current?.squad ?? null,
        current: current ? brief(current) : null,
        upcoming: upcoming ? brief(upcoming) : null,
        coverage: DATASETS.map((d) => { const row = rc.find((c) => c.dataset === d); return row ? cell(row) : noneCell(d); }),
      };
    }),
    page: q.page, pageSize: q.pageSize, total,
    totals: { visibleRepositories: totalVisible, unmappedRepositories: unmapped },
    sourceCoverage: srcCov.map((r) => ({ source: r.scopeKey.slice(7), ...cell(r) })),
    ingestion: { enabled: ingestionEnabled, canIngest: can(user, "delivery.ingest") },
    canConfigure: can(user, "delivery.configure"),
    squads: scope.squads === null ? squads : squads.filter((s) => scope.squads!.includes(s)),
    environments: { config: cfg, seen: seen.names, seenTruncated: seen.truncated, note: "Names are classified only by you. A name is never assumed to be production." },
    matrix: PROVIDER_MATRIX,
    incidentSourceConnected: incidentSourceConnected(),
  };
}

export type CandidateView = { deploymentId: number; repositoryId: number; environment: string; createdAt: string; sha: string; label: "time_window_candidate"; qualifying: false };

export async function loadIncidents(scope: DeliveryScope, q: { page: number; pageSize: number }, cfg: EnvironmentConfig) {
  const where = incidentVisibleWhere(scope);
  const [total, rows] = await Promise.all([
    prisma.deliveryIncident.count({ where }),
    prisma.deliveryIncident.findMany({
      where, orderBy: [{ openedAt: "desc" }, { id: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      include: { deployments: { include: { deployment: { select: { id: true, repositoryId: true, environmentRaw: true, createdAtSrc: true, sha: true } } }, orderBy: { deploymentId: "asc" } } },
    }),
  ]);
  const repoIds = [...new Set(rows.flatMap((r) => [r.repositoryId, ...r.deployments.map((d) => d.deployment.repositoryId)]).filter((x): x is number => x !== null))];
  const names = new Map((repoIds.length ? await prisma.scmRepository.findMany({ where: { id: { in: repoIds }, ...repoWhere(scope, "id") }, select: { id: true, fullName: true } }) : []).map((r) => [r.id, r.fullName]));
  const visible = (id: number | null) => id !== null && names.has(id);
  const hasProd = cfg.production.length > 0;
  const incidents = await Promise.all(rows.map(async (r) => {
    const links = r.deployments.filter((l) => visible(l.deployment.repositoryId)).map((l) => ({
      deploymentId: l.deploymentId, repository: names.get(l.deployment.repositoryId)!, environment: l.deployment.environmentRaw, createdAt: l.deployment.createdAtSrc.toISOString(), sha: l.deployment.sha, evidence: l.evidence, qualifying: l.qualifying, attributionNote: l.attributionNote, attributedAt: l.attributedAt?.toISOString() ?? null, attributedByUserId: l.linkedByUserId,
    }));
    let candidates: CandidateView[] = [];
    let candidateNote: string | null = null;
    if (r.repositoryId === null) candidateNote = "This incident has no repository, so no candidates are offered.";
    else if (!visible(r.repositoryId)) candidateNote = "Candidates are not available for this incident.";
    else if (!hasProd) candidateNote = "No production environment is classified yet, so no candidates are offered.";
    else {
      const window = await prisma.deliveryDeployment.findMany({
        where: { repositoryId: r.repositoryId, createdAtSrc: { gte: new Date(r.openedAt.getTime() - DAY), lte: r.openedAt } },
        orderBy: [{ createdAtSrc: "desc" }, { id: "desc" }], take: 200,
      });
      const linked = new Set(r.deployments.map((l) => l.deploymentId));
      candidates = window.filter((d) => !linked.has(d.id) && classifyEnvironment(d.environmentRaw, cfg) === "production").slice(0, 10)
        .map((d) => ({ deploymentId: d.id, repositoryId: d.repositoryId, environment: d.environmentRaw, createdAt: d.createdAtSrc.toISOString(), sha: d.sha, label: "time_window_candidate" as const, qualifying: false as const }));
      candidateNote = candidates.length ? "Production deployments in the 24 hours before the incident opened. Proximity in time is not evidence: confirm one only if you know it caused this." : "No production deployment in this repository in the 24 hours before the incident opened.";
    }
    return {
      id: r.id, source: r.source, externalId: r.externalId, title: r.title, severity: r.severity, status: r.status, openedAt: r.openedAt.toISOString(), resolvedAt: iso(r.resolvedAt),
      repositoryId: visible(r.repositoryId) ? r.repositoryId : null, repository: visible(r.repositoryId) ? names.get(r.repositoryId!)! : null,
      links, candidates, candidateNote,
    };
  }));
  return { incidents, page: q.page, pageSize: q.pageSize, total, incidentSourceConnected: incidentSourceConnected() };
}
