import type { Prisma, User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { todayStr } from "@/lib/performance/dates";
import { can, type CapacityCapability } from "./access";
import { membershipConflict, rangesOverlap, addDays, type MembershipRec } from "./calc";
import type { AdjustmentInput, HolidayInput, MembershipInput, ScheduleInput } from "./validate";

// Phase 4A planning writes. Every write: checks the capability, checks the person is inside the viewer's visibility scope (a person the viewer
// may not see is indistinguishable from one that does not exist), serialises writers per person with an advisory lock, enforces the effective-dating
// rules, and writes an audit row in the SAME transaction (a planning change cannot succeed without leaving a record).
//
// History rule: a membership or schedule that is already in force is not edited in place. Only its end date (and note) may change, and a new
// record carries the new values from a later date, so the capacity of past days does not move. Corrections are audited with before/after.

export class PlanningError extends Error {
  constructor(readonly status: 403 | 404 | 409 | 422, message: string) {
    super(message);
  }
}

export type PlanningActor = { user: User; /** Visible jira_user ids; null = unrestricted. */ visibleIds: number[] | null; today?: string };

const ymd = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);
const date = (s: string): Date => new Date(`${s}T00:00:00.000Z`);
const todayOf = (a: PlanningActor) => a.today ?? todayStr();

function need(actor: PlanningActor, capability: CapacityCapability) {
  if (!can(actor.user, capability)) throw new PlanningError(403, "Forbidden.");
}
function inScope(actor: PlanningActor, jiraUserId: number) {
  if (actor.visibleIds !== null && !actor.visibleIds.includes(jiraUserId)) throw new PlanningError(404, "Person not found.");
}
async function lockPerson(tx: Prisma.TransactionClient, jiraUserId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(7040, ${jiraUserId}::int)`;
}
async function requirePerson(tx: Prisma.TransactionClient, jiraUserId: number) {
  const u = await tx.jiraUser.findFirst({ where: { id: jiraUserId, deletedAt: null }, select: { id: true } });
  if (!u) throw new PlanningError(404, "Person not found.");
}
async function audit(tx: Prisma.TransactionClient, actor: PlanningActor, action: string, resourceType: string, resourceId: number, before: unknown, after: unknown, details?: unknown) {
  await tx.auditLog.create({
    data: {
      userId: actor.user.id,
      action,
      category: "planning",
      resourceType,
      resourceId: String(resourceId),
      beforeState: before == null ? null : JSON.stringify(before),
      afterState: after == null ? null : JSON.stringify(after),
      details: details == null ? null : JSON.stringify(details),
    },
  });
}

const memView = (m: { id: number; jiraUserId: number; squad: string; allocationPct: number; validFrom: Date; validTo: Date | null; source: string; note: string | null; version: number }) => ({
  id: m.id, jiraUserId: m.jiraUserId, squad: m.squad, allocationPct: m.allocationPct, validFrom: ymd(m.validFrom)!, validTo: ymd(m.validTo), source: m.source, note: m.note, version: m.version,
});
const schView = (s: { id: number; jiraUserId: number; hoursPerDay: number; workDays: number[]; holidayRegion: string | null; validFrom: Date; validTo: Date | null; source: string; version: number }) => ({
  id: s.id, jiraUserId: s.jiraUserId, hoursPerDay: s.hoursPerDay, workDays: s.workDays, holidayRegion: s.holidayRegion, validFrom: ymd(s.validFrom)!, validTo: ymd(s.validTo), source: s.source, version: s.version,
});
const adjView = (a: { id: number; jiraUserId: number; kind: string; startDate: Date; endDate: Date; hours: number; basis: string; squad: string | null; projectKey: string | null; label: string | null; justification: string | null; source: string; version: number }) => ({
  id: a.id, jiraUserId: a.jiraUserId, kind: a.kind, startDate: ymd(a.startDate)!, endDate: ymd(a.endDate)!, hours: a.hours, basis: a.basis, squad: a.squad, projectKey: a.projectKey, label: a.label, justification: a.justification, source: a.source, version: a.version,
});

/** Close open-ended records that start before `from` so a new record can begin on `from`; any other overlap is a conflict. */
type Ranged = { id: number; validFrom: string; validTo: string | null };
const overlapError = (o: Ranged, what: string) => new PlanningError(409, `This overlaps an existing ${what} (from ${o.validFrom}${o.validTo ? ` to ${o.validTo}` : ""}). End or correct that record first.`);
function planClose<T extends Ranged>(overlapping: T[], from: string, what: string): T[] {
  for (const o of overlapping) if (!(o.validTo === null && o.validFrom < from)) throw overlapError(o, what);
  return overlapping;
}

// ---------- memberships ----------

export async function createMembership(actor: PlanningActor, input: MembershipInput, opts: { closeOpen?: boolean } = {}) {
  need(actor, "capacity.edit");
  inScope(actor, input.jiraUserId);
  return prisma.$transaction(async (tx) => {
    await requirePerson(tx, input.jiraUserId);
    await lockPerson(tx, input.jiraUserId);
    const existing = (await tx.capacityMembership.findMany({ where: { jiraUserId: input.jiraUserId } })).map(memView);
    const overlapping = existing.filter((m) => m.squad === input.squad && rangesOverlap(m, input));
    if (overlapping.length > 0 && !opts.closeOpen) throw overlapError(overlapping[0], "membership");
    const toClose = planClose(overlapping, input.validFrom, "membership");
    const after = existing.filter((m) => !toClose.some((c) => c.id === m.id)).concat(toClose.map((c) => ({ ...c, validTo: addDays(input.validFrom, -1) })));
    const clash = membershipConflict(after as MembershipRec[], { ...input });
    if (clash) throw new PlanningError(409, `That would allocate this person ${clash.total}% across squads from ${clash.date}. A person's shares may not exceed 100%.`);
    for (const c of toClose) {
      const row = await tx.capacityMembership.update({ where: { id: c.id }, data: { validTo: date(addDays(input.validFrom, -1)), version: { increment: 1 }, updatedByUserId: actor.user.id } });
      await audit(tx, actor, "capacity.membership.ended", "capacity_membership", c.id, c, memView(row), { reason: "superseded by a new record" });
    }
    const row = await tx.capacityMembership.create({ data: { ...input, validFrom: date(input.validFrom), validTo: input.validTo ? date(input.validTo) : null, createdByUserId: actor.user.id, updatedByUserId: actor.user.id } });
    await audit(tx, actor, "capacity.membership.created", "capacity_membership", row.id, null, memView(row));
    return memView(row);
  });
}

export async function updateMembership(actor: PlanningActor, id: number, expectedVersion: number, patch: Partial<Pick<MembershipInput, "allocationPct" | "validTo" | "note">>) {
  need(actor, "capacity.edit");
  return prisma.$transaction(async (tx) => {
    const cur = await tx.capacityMembership.findUnique({ where: { id } });
    if (!cur) throw new PlanningError(404, "Record not found.");
    inScope(actor, cur.jiraUserId);
    await lockPerson(tx, cur.jiraUserId);
    const fresh = await tx.capacityMembership.findUnique({ where: { id } });
    if (!fresh || fresh.version !== expectedVersion) throw new PlanningError(409, "This record was changed by someone else. Reload it and try again.");
    const started = (ymd(fresh.validFrom) as string) <= todayOf(actor);
    if (started && patch.allocationPct !== undefined && patch.allocationPct !== fresh.allocationPct) throw new PlanningError(422, "This membership is already in force. End it and add a new one so earlier capacity does not change.");
    const next = { allocationPct: patch.allocationPct ?? fresh.allocationPct, validTo: patch.validTo === undefined ? ymd(fresh.validTo) : patch.validTo, note: patch.note === undefined ? fresh.note : patch.note };
    if (next.validTo !== null && next.validTo < (ymd(fresh.validFrom) as string)) throw new PlanningError(422, "validTo is before validFrom.");
    const others = (await tx.capacityMembership.findMany({ where: { jiraUserId: fresh.jiraUserId, id: { not: id } } })).map(memView);
    const self = { ...memView(fresh), ...next };
    if (others.some((o) => o.squad === self.squad && rangesOverlap(o, self))) throw new PlanningError(409, "This would overlap another membership of the same squad.");
    const clash = membershipConflict(others as MembershipRec[], self);
    if (clash) throw new PlanningError(409, `That would allocate this person ${clash.total}% across squads from ${clash.date}.`);
    const row = await tx.capacityMembership.update({ where: { id }, data: { allocationPct: next.allocationPct, validTo: next.validTo ? date(next.validTo) : null, note: next.note, version: { increment: 1 }, updatedByUserId: actor.user.id } });
    await audit(tx, actor, "capacity.membership.updated", "capacity_membership", id, memView(fresh), memView(row));
    return memView(row);
  });
}

export async function deleteMembership(actor: PlanningActor, id: number) {
  need(actor, "capacity.edit");
  await prisma.$transaction(async (tx) => {
    const cur = await tx.capacityMembership.findUnique({ where: { id } });
    if (!cur) throw new PlanningError(404, "Record not found.");
    inScope(actor, cur.jiraUserId);
    await lockPerson(tx, cur.jiraUserId);
    if ((ymd(cur.validFrom) as string) <= todayOf(actor)) throw new PlanningError(422, "This membership is already in force and cannot be deleted. End it instead.");
    await tx.capacityMembership.delete({ where: { id } });
    await audit(tx, actor, "capacity.membership.deleted", "capacity_membership", id, memView(cur), null);
  });
}

// ---------- schedules ----------

export async function createSchedule(actor: PlanningActor, input: ScheduleInput, opts: { closeOpen?: boolean } = {}) {
  need(actor, "capacity.edit");
  inScope(actor, input.jiraUserId);
  return prisma.$transaction(async (tx) => {
    await requirePerson(tx, input.jiraUserId);
    await lockPerson(tx, input.jiraUserId);
    const existing = (await tx.capacitySchedule.findMany({ where: { jiraUserId: input.jiraUserId } })).map(schView);
    const overlapping = existing.filter((s) => rangesOverlap(s, input));
    if (overlapping.length > 0 && !opts.closeOpen) throw overlapError(overlapping[0], "schedule");
    const toClose = planClose(overlapping, input.validFrom, "schedule");
    for (const c of toClose) {
      const row = await tx.capacitySchedule.update({ where: { id: c.id }, data: { validTo: date(addDays(input.validFrom, -1)), version: { increment: 1 }, updatedByUserId: actor.user.id } });
      await audit(tx, actor, "capacity.schedule.ended", "capacity_schedule", c.id, c, schView(row), { reason: "superseded by a new record" });
    }
    const row = await tx.capacitySchedule.create({ data: { ...input, validFrom: date(input.validFrom), validTo: input.validTo ? date(input.validTo) : null, createdByUserId: actor.user.id, updatedByUserId: actor.user.id } });
    await audit(tx, actor, "capacity.schedule.created", "capacity_schedule", row.id, null, schView(row));
    return schView(row);
  });
}

export async function updateSchedule(actor: PlanningActor, id: number, expectedVersion: number, patch: Partial<Pick<ScheduleInput, "hoursPerDay" | "workDays" | "holidayRegion" | "validTo">>) {
  need(actor, "capacity.edit");
  return prisma.$transaction(async (tx) => {
    const cur = await tx.capacitySchedule.findUnique({ where: { id } });
    if (!cur) throw new PlanningError(404, "Record not found.");
    inScope(actor, cur.jiraUserId);
    await lockPerson(tx, cur.jiraUserId);
    const fresh = await tx.capacitySchedule.findUnique({ where: { id } });
    if (!fresh || fresh.version !== expectedVersion) throw new PlanningError(409, "This record was changed by someone else. Reload it and try again.");
    const started = (ymd(fresh.validFrom) as string) <= todayOf(actor);
    const changesShape = (patch.hoursPerDay !== undefined && patch.hoursPerDay !== fresh.hoursPerDay) || (patch.workDays !== undefined && patch.workDays.join() !== fresh.workDays.join()) || (patch.holidayRegion !== undefined && patch.holidayRegion !== fresh.holidayRegion);
    if (started && changesShape) throw new PlanningError(422, "This schedule is already in force. Add a new schedule from the date the change takes effect so earlier capacity does not change.");
    const validTo = patch.validTo === undefined ? ymd(fresh.validTo) : patch.validTo;
    if (validTo !== null && validTo < (ymd(fresh.validFrom) as string)) throw new PlanningError(422, "validTo is before validFrom.");
    const others = (await tx.capacitySchedule.findMany({ where: { jiraUserId: fresh.jiraUserId, id: { not: id } } })).map(schView);
    if (others.some((o) => rangesOverlap(o, { validFrom: ymd(fresh.validFrom)!, validTo }))) throw new PlanningError(409, "This would overlap another schedule.");
    const row = await tx.capacitySchedule.update({
      where: { id },
      data: { hoursPerDay: patch.hoursPerDay ?? fresh.hoursPerDay, workDays: patch.workDays ?? fresh.workDays, holidayRegion: patch.holidayRegion === undefined ? fresh.holidayRegion : patch.holidayRegion, validTo: validTo ? date(validTo) : null, version: { increment: 1 }, updatedByUserId: actor.user.id },
    });
    await audit(tx, actor, "capacity.schedule.updated", "capacity_schedule", id, schView(fresh), schView(row));
    return schView(row);
  });
}

export async function deleteSchedule(actor: PlanningActor, id: number) {
  need(actor, "capacity.edit");
  await prisma.$transaction(async (tx) => {
    const cur = await tx.capacitySchedule.findUnique({ where: { id } });
    if (!cur) throw new PlanningError(404, "Record not found.");
    inScope(actor, cur.jiraUserId);
    await lockPerson(tx, cur.jiraUserId);
    if ((ymd(cur.validFrom) as string) <= todayOf(actor)) throw new PlanningError(422, "This schedule is already in force and cannot be deleted. End it instead.");
    await tx.capacitySchedule.delete({ where: { id } });
    await audit(tx, actor, "capacity.schedule.deleted", "capacity_schedule", id, schView(cur), null);
  });
}

// ---------- adjustments (non-delivery, planned, override) ----------

const adjCapability = (kind: string): CapacityCapability => (kind === "override" ? "capacity.override" : "capacity.edit");

export async function createAdjustment(actor: PlanningActor, input: AdjustmentInput) {
  need(actor, adjCapability(input.kind));
  inScope(actor, input.jiraUserId);
  return prisma.$transaction(async (tx) => {
    await requirePerson(tx, input.jiraUserId);
    await lockPerson(tx, input.jiraUserId);
    const row = await tx.capacityAdjustment.create({ data: { ...input, startDate: date(input.startDate), endDate: date(input.endDate), createdByUserId: actor.user.id, updatedByUserId: actor.user.id } });
    await audit(tx, actor, `capacity.${input.kind}.created`, "capacity_adjustment", row.id, null, adjView(row), input.kind === "override" ? { justification: input.justification } : undefined);
    return adjView(row);
  });
}

export async function updateAdjustment(actor: PlanningActor, id: number, expectedVersion: number, patch: Partial<Pick<AdjustmentInput, "startDate" | "endDate" | "hours" | "basis" | "squad" | "projectKey" | "label" | "justification">>) {
  return prisma.$transaction(async (tx) => {
    const cur = await tx.capacityAdjustment.findUnique({ where: { id } });
    if (!cur) throw new PlanningError(404, "Record not found.");
    need(actor, adjCapability(cur.kind));
    inScope(actor, cur.jiraUserId);
    await lockPerson(tx, cur.jiraUserId);
    const startDate = patch.startDate ?? (ymd(cur.startDate) as string);
    const endDate = patch.endDate ?? (ymd(cur.endDate) as string);
    if (endDate < startDate) throw new PlanningError(422, "endDate is before startDate.");
    const justification = patch.justification === undefined ? cur.justification : patch.justification;
    if (cur.kind === "override" && (!justification || justification.trim().length < 10)) throw new PlanningError(422, "An override needs a written justification of at least 10 characters.");
    const res = await tx.capacityAdjustment.updateMany({
      where: { id, version: expectedVersion },
      data: { startDate: date(startDate), endDate: date(endDate), hours: patch.hours ?? cur.hours, basis: patch.basis ?? cur.basis, squad: patch.squad === undefined ? cur.squad : patch.squad, projectKey: patch.projectKey === undefined ? cur.projectKey : patch.projectKey, label: patch.label === undefined ? cur.label : patch.label, justification, version: { increment: 1 }, updatedByUserId: actor.user.id },
    });
    if (res.count === 0) throw new PlanningError(409, "This record was changed by someone else. Reload it and try again.");
    const row = await tx.capacityAdjustment.findUniqueOrThrow({ where: { id } });
    await audit(tx, actor, `capacity.${cur.kind}.updated`, "capacity_adjustment", id, adjView(cur), adjView(row));
    return adjView(row);
  });
}

export async function deleteAdjustment(actor: PlanningActor, id: number) {
  await prisma.$transaction(async (tx) => {
    const cur = await tx.capacityAdjustment.findUnique({ where: { id } });
    if (!cur) throw new PlanningError(404, "Record not found.");
    need(actor, adjCapability(cur.kind));
    inScope(actor, cur.jiraUserId);
    await lockPerson(tx, cur.jiraUserId);
    await tx.capacityAdjustment.delete({ where: { id } });
    await audit(tx, actor, `capacity.${cur.kind}.deleted`, "capacity_adjustment", id, adjView(cur), null);
  });
}

// ---------- holidays (not person-scoped: unrestricted editors only) ----------

export async function upsertHoliday(actor: PlanningActor, input: HolidayInput) {
  need(actor, "capacity.edit");
  if (actor.visibleIds !== null) throw new PlanningError(403, "Forbidden.");
  return prisma.$transaction(async (tx) => {
    const before = await tx.capacityHoliday.findUnique({ where: { region_onDate: { region: input.region, onDate: date(input.onDate) } } });
    const row = await tx.capacityHoliday.upsert({ where: { region_onDate: { region: input.region, onDate: date(input.onDate) } }, create: { ...input, onDate: date(input.onDate) }, update: { name: input.name, source: input.source } });
    await audit(tx, actor, before ? "capacity.holiday.updated" : "capacity.holiday.created", "capacity_holiday", row.id, before && { region: before.region, onDate: ymd(before.onDate), name: before.name }, { region: row.region, onDate: ymd(row.onDate), name: row.name, source: row.source });
    return { id: row.id, region: row.region, onDate: ymd(row.onDate)!, name: row.name, source: row.source };
  });
}

export async function deleteHoliday(actor: PlanningActor, id: number) {
  need(actor, "capacity.edit");
  if (actor.visibleIds !== null) throw new PlanningError(403, "Forbidden.");
  await prisma.$transaction(async (tx) => {
    const cur = await tx.capacityHoliday.findUnique({ where: { id } });
    if (!cur) throw new PlanningError(404, "Record not found.");
    await tx.capacityHoliday.delete({ where: { id } });
    await audit(tx, actor, "capacity.holiday.deleted", "capacity_holiday", id, { region: cur.region, onDate: ymd(cur.onDate), name: cur.name }, null);
  });
}

/** The change history of planning records for people the viewer may see (newest first). Audit rows for hidden people are never returned. */
export async function listPlanningAudit(actor: PlanningActor, opts: { jiraUserId?: number; limit?: number } = {}) {
  need(actor, "capacity.view_squad");
  const rows = await prisma.auditLog.findMany({ where: { category: "planning" }, orderBy: { id: "desc" }, take: 500, include: { user: { select: { name: true } } } });
  const out = [];
  for (const r of rows) {
    const state = JSON.parse(r.afterState ?? r.beforeState ?? "{}") as { jiraUserId?: number };
    if (state.jiraUserId !== undefined) {
      if (actor.visibleIds !== null && !actor.visibleIds.includes(state.jiraUserId)) continue;
      if (opts.jiraUserId !== undefined && state.jiraUserId !== opts.jiraUserId) continue;
      if (!can(actor.user, "capacity.view_individual")) continue;
    } else if (actor.visibleIds !== null || opts.jiraUserId !== undefined) continue; // holiday rows: unrestricted viewers only
    out.push({ id: r.id, at: r.createdAt.toISOString(), action: r.action, resourceType: r.resourceType, resourceId: r.resourceId, by: r.user?.name ?? null, before: r.beforeState ? JSON.parse(r.beforeState) : null, after: r.afterState ? JSON.parse(r.afterState) : null });
    if (out.length >= (opts.limit ?? 100)) break;
  }
  return out;
}
