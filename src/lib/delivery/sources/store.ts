import { Prisma, type User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { invalidateSettingsSnapshot } from "@/lib/settings";
import { can } from "../access";
import { DEFAULT_ENVIRONMENTS, parseEnvironmentConfig, type EnvironmentConfig } from "../environments";
import { canSeeRepo, todayYmd, type DeliveryScope } from "../scope";
import { dateYmd, parseEndMapping, parseLink, parseMapping, planMapping, ymdDate, addDays } from "./validate";

// Delivery Sources writes. Every write: needs delivery.configure, stays inside the viewer's repository scope (a hidden repository or incident is
// indistinguishable from a missing one), serialises writers with a transaction-scoped advisory lock and writes its audit row (category `delivery`,
// before/after) in the SAME transaction. Mappings are read-time attribution: nothing here rewrites a past event.

export class SourcesError extends Error {
  constructor(readonly status: 403 | 404 | 409 | 422, message: string) {
    super(message);
  }
}
export type SourcesActor = { user: User; scope: DeliveryScope; today?: string };
const todayOf = (a: SourcesActor) => a.today ?? todayYmd();

const LOCK_MAPPING = 7050; // per repository
const LOCK_LINK = 7051; // per incident

function need(a: SourcesActor) {
  if (!can(a.user, "delivery.configure")) throw new SourcesError(403, "Forbidden.");
}
async function audit(tx: Prisma.TransactionClient, a: SourcesActor, action: string, resourceType: string, resourceId: string, before: unknown, after: unknown, details?: unknown) {
  await tx.auditLog.create({
    data: { userId: a.user.id, action, category: "delivery", resourceType, resourceId, beforeState: before == null ? null : JSON.stringify(before), afterState: after == null ? null : JSON.stringify(after), details: details == null ? null : JSON.stringify(details) },
  });
}

export type MappingView = { id: number; repositoryId: number; squad: string; effectiveFrom: string; effectiveTo: string | null; createdByUserId: number | null; createdAt: string };
type MappingRow = { id: number; repositoryId: number; squad: string; effectiveFrom: Date; effectiveTo: Date | null; createdByUserId: number | null; createdAt: Date };
export const mappingView = (m: MappingRow): MappingView => ({ id: m.id, repositoryId: m.repositoryId, squad: m.squad, effectiveFrom: dateYmd(m.effectiveFrom), effectiveTo: m.effectiveTo ? dateYmd(m.effectiveTo) : null, createdByUserId: m.createdByUserId, createdAt: m.createdAt.toISOString() });

/** Squads that exist: those of Jira users and of the roster. Exact names only; there is no fuzzy matching. */
export async function knownSquads(db: Pick<typeof prisma, "jiraUser" | "squadRosterMember"> = prisma): Promise<string[]> {
  const [j, r] = await Promise.all([
    db.jiraUser.findMany({ where: { deletedAt: null, squad: { not: null } }, select: { squad: true }, distinct: ["squad"] }),
    db.squadRosterMember.findMany({ where: { squad: { not: null } }, select: { squad: true }, distinct: ["squad"] }),
  ]);
  return [...new Set([...j, ...r].map((x) => x.squad as string).filter((s) => s.trim()))].sort((a, b) => a.localeCompare(b));
}

function seeRepo(a: SourcesActor, repositoryId: number) {
  if (!canSeeRepo(a.scope, repositoryId)) throw new SourcesError(404, "Repository not found.");
}
async function lock(tx: Prisma.TransactionClient, ns: number, id: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ns}::int, ${id}::int)`;
}

export async function createMapping(a: SourcesActor, raw: Record<string, unknown>): Promise<MappingView> {
  need(a);
  const p = parseMapping(raw, todayOf(a));
  if (!p.ok) throw new SourcesError(422, p.message);
  const { repositoryId, squad, effectiveFrom } = p.value;
  seeRepo(a, repositoryId);
  return prisma.$transaction(async (tx) => {
    await lock(tx, LOCK_MAPPING, repositoryId);
    if (!(await tx.scmRepository.findUnique({ where: { id: repositoryId }, select: { id: true } }))) throw new SourcesError(404, "Repository not found.");
    const squads = await knownSquads(tx);
    if (!squads.includes(squad) || (a.scope.squads !== null && !a.scope.squads.includes(squad))) throw new SourcesError(422, `"${squad}" is not a known squad. Pick a squad from the roster.`);
    const existing = (await tx.deliveryRepoMapping.findMany({ where: { repositoryId } })).map((m) => ({ id: m.id, squad: m.squad, effectiveFrom: dateYmd(m.effectiveFrom), effectiveTo: m.effectiveTo ? dateYmd(m.effectiveTo) : null }));
    const plan = planMapping(existing, effectiveFrom, squad);
    if (!plan.ok) throw new SourcesError(409, plan.message);
    if (plan.endOpen) {
      const before = await tx.deliveryRepoMapping.findUniqueOrThrow({ where: { id: plan.endOpen.id } });
      const ended = await tx.deliveryRepoMapping.update({ where: { id: before.id }, data: { effectiveTo: ymdDate(addDays(effectiveFrom, -1)) } });
      await audit(tx, a, "delivery.mapping.ended", "delivery_repo_mapping", String(before.id), mappingView(before), mappingView(ended), { reason: "superseded by a new mapping" });
    }
    const row = await tx.deliveryRepoMapping.create({ data: { repositoryId, squad, effectiveFrom: ymdDate(effectiveFrom), createdByUserId: a.user.id } });
    await audit(tx, a, "delivery.mapping.created", "delivery_repo_mapping", String(row.id), null, mappingView(row));
    return mappingView(row);
  });
}

export async function endMapping(a: SourcesActor, raw: Record<string, unknown>): Promise<MappingView> {
  need(a);
  const p = parseEndMapping(raw, todayOf(a));
  if (!p.ok) throw new SourcesError(422, p.message);
  const first = await prisma.deliveryRepoMapping.findUnique({ where: { id: p.value.id } });
  if (!first) throw new SourcesError(404, "Mapping not found.");
  seeRepo(a, first.repositoryId);
  return prisma.$transaction(async (tx) => {
    await lock(tx, LOCK_MAPPING, first.repositoryId);
    const cur = await tx.deliveryRepoMapping.findUnique({ where: { id: first.id } });
    if (!cur) throw new SourcesError(404, "Mapping not found.");
    if (cur.effectiveTo) throw new SourcesError(409, "This mapping has already ended.");
    if (p.value.effectiveTo < dateYmd(cur.effectiveFrom)) throw new SourcesError(422, "The end date is before the mapping starts.");
    const row = await tx.deliveryRepoMapping.update({ where: { id: cur.id }, data: { effectiveTo: ymdDate(p.value.effectiveTo) } });
    await audit(tx, a, "delivery.mapping.ended", "delivery_repo_mapping", String(cur.id), mappingView(cur), mappingView(row));
    return mappingView(row);
  });
}

/** Only a mapping that has not started yet can be deleted; one already in force is ended, so attribution of past days does not move. */
export async function deleteMapping(a: SourcesActor, id: number): Promise<void> {
  need(a);
  if (!Number.isInteger(id) || id <= 0) throw new SourcesError(422, "id must be a positive integer.");
  const first = await prisma.deliveryRepoMapping.findUnique({ where: { id } });
  if (!first) throw new SourcesError(404, "Mapping not found.");
  seeRepo(a, first.repositoryId);
  await prisma.$transaction(async (tx) => {
    await lock(tx, LOCK_MAPPING, first.repositoryId);
    const cur = await tx.deliveryRepoMapping.findUnique({ where: { id } });
    if (!cur) throw new SourcesError(404, "Mapping not found.");
    if (dateYmd(cur.effectiveFrom) <= todayOf(a)) throw new SourcesError(422, "This mapping is already in force and cannot be deleted. End it instead.");
    await tx.deliveryRepoMapping.delete({ where: { id } });
    await audit(tx, a, "delivery.mapping.deleted", "delivery_repo_mapping", String(id), mappingView(cur), null);
  });
}

export async function mappingHistory(scope: DeliveryScope, repositoryId: number): Promise<MappingView[]> {
  if (!canSeeRepo(scope, repositoryId)) throw new SourcesError(404, "Repository not found.");
  const rows = await prisma.deliveryRepoMapping.findMany({ where: { repositoryId, ...(scope.squads === null ? {} : { squad: { in: scope.squads } }) }, orderBy: [{ effectiveFrom: "desc" }, { id: "desc" }], take: 200 });
  return rows.map(mappingView);
}

// ---------- environments ----------

export const ENV_KEY = "delivery.environments.config";

export async function readEnvironmentConfig(): Promise<EnvironmentConfig> {
  const row = await prisma.setting.findUnique({ where: { key: ENV_KEY } });
  if (!row) return DEFAULT_ENVIRONMENTS;
  try {
    const p = parseEnvironmentConfig(JSON.parse(row.value));
    return p.ok ? p.config : DEFAULT_ENVIRONMENTS;
  } catch {
    return DEFAULT_ENVIRONMENTS;
  }
}

export async function saveEnvironmentConfig(a: SourcesActor, raw: unknown): Promise<EnvironmentConfig> {
  need(a);
  const p = parseEnvironmentConfig(raw);
  if (!p.ok) throw new SourcesError(422, p.message);
  const encoded = JSON.stringify(p.config);
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_MAPPING}::int, 0)`;
    const row = await tx.setting.findUnique({ where: { key: ENV_KEY } });
    let before: EnvironmentConfig = DEFAULT_ENVIRONMENTS;
    try {
      const b = row ? parseEnvironmentConfig(JSON.parse(row.value)) : null;
      if (b?.ok) before = b.config;
    } catch {
      /* corrupt stored value counts as empty */
    }
    await tx.setting.upsert({ where: { key: ENV_KEY }, update: { value: encoded }, create: { key: ENV_KEY, value: encoded } });
    await audit(tx, a, "delivery.environments.updated", "setting", ENV_KEY, before, p.config);
    return p.config;
  });
  invalidateSettingsSnapshot();
  return result;
}

// ---------- incident <-> deployment links ----------

type LinkRow = { incidentId: number; deploymentId: number; evidence: string; qualifying: boolean; linkedByUserId: number | null; attributionNote?: string | null; attributedAt?: Date | null };
const linkView = (l: LinkRow) => ({ incidentId: l.incidentId, deploymentId: l.deploymentId, evidence: l.evidence, qualifying: l.qualifying, linkedByUserId: l.linkedByUserId, attributionNote: l.attributionNote ?? null, attributedAt: l.attributedAt?.toISOString() ?? null });

/** An incident is visible when its repository is in scope, or a qualifying link points at a deployment in a visible repository. Unrestricted sees all. */
export const incidentVisibleWhere = (scope: DeliveryScope): Prisma.DeliveryIncidentWhereInput =>
  scope.repositoryIds === null ? {} : { OR: [{ repositoryId: { in: scope.repositoryIds } }, { deployments: { some: { qualifying: true, deployment: { repositoryId: { in: scope.repositoryIds } } } } }] };

export async function createLink(a: SourcesActor, raw: Record<string, unknown>) {
  need(a);
  const p = parseLink(raw);
  if (!p.ok) throw new SourcesError(422, p.message);
  const { incidentId, deploymentId, note } = p.value;
  return prisma.$transaction(async (tx) => {
    await lock(tx, LOCK_LINK, incidentId);
    const incident = await tx.deliveryIncident.findFirst({ where: { id: incidentId, ...incidentVisibleWhere(a.scope) }, select: { id: true, openedAt: true } });
    if (!incident) throw new SourcesError(404, "Incident not found.");
    const dep = await tx.deliveryDeployment.findUnique({ where: { id: deploymentId }, select: { id: true, repositoryId: true, createdAtSrc: true } });
    if (!dep || !canSeeRepo(a.scope, dep.repositoryId)) throw new SourcesError(404, "Deployment not found.");
    // A deployment that began after the incident was opened cannot have caused it.
    if (dep.createdAtSrc > incident.openedAt) throw new SourcesError(422, "That deployment started after the incident was opened, so it cannot be recorded as the cause.");
    const cur = await tx.deliveryIncidentDeployment.findUnique({ where: { incidentId_deploymentId: { incidentId, deploymentId } } });
    if (cur?.qualifying) throw new SourcesError(409, "This deployment is already linked to this incident.");
    const data = { evidence: "explicit_link", qualifying: true, linkedByUserId: a.user.id, attributionNote: note, attributedAt: new Date() };
    const row = cur
      ? await tx.deliveryIncidentDeployment.update({ where: { incidentId_deploymentId: { incidentId, deploymentId } }, data })
      : await tx.deliveryIncidentDeployment.create({ data: { incidentId, deploymentId, ...data } });
    await audit(tx, a, "delivery.incident_link.created", "delivery_incident_link", `${incidentId}:${deploymentId}`, cur ? linkView(cur) : null, linkView(row));
    return linkView(row);
  });
}

export async function deleteLink(a: SourcesActor, raw: Record<string, unknown>): Promise<void> {
  need(a);
  const p = parseLink(raw, false);
  if (!p.ok) throw new SourcesError(422, p.message);
  const { incidentId, deploymentId } = p.value;
  await prisma.$transaction(async (tx) => {
    await lock(tx, LOCK_LINK, incidentId);
    const incident = await tx.deliveryIncident.findFirst({ where: { id: incidentId, ...incidentVisibleWhere(a.scope) }, select: { id: true } });
    const cur = incident ? await tx.deliveryIncidentDeployment.findUnique({ where: { incidentId_deploymentId: { incidentId, deploymentId }}, include: { deployment: { select: { repositoryId: true } } } }) : null;
    if (!cur || !canSeeRepo(a.scope, cur.deployment.repositoryId)) throw new SourcesError(404, "Link not found.");
    if (cur.evidence !== "explicit_link") throw new SourcesError(422, "Only an explicit link made here can be removed; links from a source are not edited.");
    await tx.deliveryIncidentDeployment.delete({ where: { incidentId_deploymentId: { incidentId, deploymentId } } });
    await audit(tx, a, "delivery.incident_link.deleted", "delivery_incident_link", `${incidentId}:${deploymentId}`, linkView(cur), null);
  });
}
