import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { can } from "@/lib/capacity/access";
import { failure, gate, json, readBody } from "@/lib/capacity/gate";
import * as store from "@/lib/capacity/store";
import { parseAdjustment, parseHoliday, parseMembership, parseSchedule } from "@/lib/capacity/validate";

export const dynamic = "force-dynamic";
const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const ID = /^\d{1,9}$/;

/** One person's planning records (memberships, schedules, adjustments), for people the viewer may see and only with individual access. */
export async function GET(req: NextRequest) {
  const g = await gate("capacity", "capacity.view_individual");
  if (!g.ok) return g.response;
  const raw = req.nextUrl.searchParams.get("jiraUserId") ?? "";
  if (!ID.test(raw)) return json({ message: "jiraUserId is required." }, 422);
  const id = Number(raw);
  if (g.ctx.visibleIds !== null && !g.ctx.visibleIds.includes(id)) return json({ message: "Person not found." }, 404);
  try {
    const [memberships, schedules, adjustments] = await Promise.all([
      prisma.capacityMembership.findMany({ where: { jiraUserId: id }, orderBy: { validFrom: "desc" } }),
      prisma.capacitySchedule.findMany({ where: { jiraUserId: id }, orderBy: { validFrom: "desc" } }),
      prisma.capacityAdjustment.findMany({ where: { jiraUserId: id }, orderBy: { startDate: "desc" } }),
    ]);
    const includeJustification = can(g.user, "capacity.edit");
    return json({
      memberships: memberships.map((m) => ({ ...m, validFrom: ymd(m.validFrom), validTo: ymd(m.validTo), createdAt: undefined, updatedAt: undefined })),
      schedules: schedules.map((s) => ({ ...s, validFrom: ymd(s.validFrom), validTo: ymd(s.validTo), createdAt: undefined, updatedAt: undefined })),
      adjustments: adjustments.map((a) => ({ ...a, startDate: ymd(a.startDate), endDate: ymd(a.endDate), justification: includeJustification ? a.justification : null, createdAt: undefined, updatedAt: undefined })),
    });
  } catch (e) {
    return failure(e, "load planning records");
  }
}

/** Create. body: { type: membership | schedule | adjustment | holiday, ...fields, closeOpen? }. The store enforces capability, scope, rules and audit. */
export async function POST(req: NextRequest) {
  const g = await gate("capacity", "capacity.edit");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request." }, 400);
  const actor = { user: g.user, visibleIds: g.ctx.visibleIds };
  const closeOpen = body.closeOpen === true;
  try {
    if (body.type === "membership") {
      const p = parseMembership(body);
      return p.ok ? json({ record: await store.createMembership(actor, p.value, { closeOpen }) }, 201) : json({ message: p.message }, 422);
    }
    if (body.type === "schedule") {
      const p = parseSchedule(body);
      return p.ok ? json({ record: await store.createSchedule(actor, p.value, { closeOpen }) }, 201) : json({ message: p.message }, 422);
    }
    if (body.type === "adjustment") {
      const p = parseAdjustment(body);
      return p.ok ? json({ record: await store.createAdjustment(actor, p.value) }, 201) : json({ message: p.message }, 422);
    }
    if (body.type === "holiday") {
      const p = parseHoliday(body);
      return p.ok ? json({ record: await store.upsertHoliday(actor, p.value) }, 201) : json({ message: p.message }, 422);
    }
    return json({ message: "Unknown record type." }, 422);
  } catch (e) {
    return failure(e, "save the planning record");
  }
}

/** Change. body: { type, id, version, patch }. Memberships/schedules in force accept only an end date; the rest is a new record. */
export async function PATCH(req: NextRequest) {
  const g = await gate("capacity", "capacity.edit");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body || !Number.isInteger(body.id) || !Number.isInteger(body.version) || typeof body.patch !== "object" || body.patch === null) return json({ message: "Invalid request." }, 400);
  const actor = { user: g.user, visibleIds: g.ctx.visibleIds };
  const id = body.id as number;
  const version = body.version as number;
  const patch = body.patch as Record<string, unknown>;
  try {
    if (body.type === "membership") {
      const pct = patch.allocationPct === undefined ? undefined : patch.allocationPct;
      if (pct !== undefined && !(Number.isInteger(pct) && (pct as number) >= 1 && (pct as number) <= 100)) return json({ message: "allocationPct must be 1 to 100." }, 422);
      return json({ record: await store.updateMembership(actor, id, version, { allocationPct: pct as number | undefined, validTo: patch.validTo === undefined ? undefined : (patch.validTo as string | null), note: patch.note === undefined ? undefined : (patch.note as string | null) }) });
    }
    if (body.type === "schedule") {
      const merged = { jiraUserId: 1, hoursPerDay: patch.hoursPerDay ?? 8, workDays: patch.workDays ?? [1], holidayRegion: patch.holidayRegion ?? null, validFrom: "2000-01-01", validTo: patch.validTo ?? null };
      const p = parseSchedule(merged);
      if (!p.ok) return json({ message: p.message }, 422);
      return json({ record: await store.updateSchedule(actor, id, version, { hoursPerDay: patch.hoursPerDay === undefined ? undefined : p.value.hoursPerDay, workDays: patch.workDays === undefined ? undefined : p.value.workDays, holidayRegion: patch.holidayRegion === undefined ? undefined : p.value.holidayRegion, validTo: patch.validTo === undefined ? undefined : p.value.validTo }) });
    }
    if (body.type === "adjustment") {
      const p = parseAdjustment({ jiraUserId: 1, kind: "planned", startDate: "2000-01-01", endDate: "2000-01-01", hours: 0, ...patch });
      if (!p.ok && !/justification/.test(p.message)) return json({ message: p.message }, 422);
      const v = p.ok ? p.value : null;
      return json({ record: await store.updateAdjustment(actor, id, version, { startDate: patch.startDate === undefined ? undefined : String(patch.startDate), endDate: patch.endDate === undefined ? undefined : String(patch.endDate), hours: v && patch.hours !== undefined ? v.hours : undefined, basis: v && patch.basis !== undefined ? v.basis : undefined, squad: patch.squad === undefined ? undefined : (patch.squad as string | null), projectKey: v && patch.projectKey !== undefined ? v.projectKey : undefined, label: patch.label === undefined ? undefined : (patch.label as string | null), justification: patch.justification === undefined ? undefined : String(patch.justification ?? "") }) });
    }
    return json({ message: "Unknown record type." }, 422);
  } catch (e) {
    return failure(e, "change the planning record");
  }
}

/** Delete: ?type=membership|schedule|adjustment|holiday&id= . Records already in force cannot be deleted; end them instead. */
export async function DELETE(req: NextRequest) {
  const g = await gate("capacity", "capacity.edit");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const raw = q.get("id") ?? "";
  if (!ID.test(raw)) return json({ message: "id is required." }, 422);
  const id = Number(raw);
  const actor = { user: g.user, visibleIds: g.ctx.visibleIds };
  try {
    const type = q.get("type");
    if (type === "membership") await store.deleteMembership(actor, id);
    else if (type === "schedule") await store.deleteSchedule(actor, id);
    else if (type === "adjustment") await store.deleteAdjustment(actor, id);
    else if (type === "holiday") await store.deleteHoliday(actor, id);
    else return json({ message: "Unknown record type." }, 422);
    return json({});
  } catch (e) {
    return failure(e, "delete the planning record");
  }
}
