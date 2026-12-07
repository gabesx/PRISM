import { Prisma, type User } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { canManagePersonLeave, getCurrentUser, hasPermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { loadActorContext } from "@/lib/performance/actor";
import {
  enumerateInclusiveYmd,
  isValidDateStr,
  MAX_LEAVE_RANGE_DAYS,
} from "@/lib/performance/dates";
import { jiraUserInLeaveScope, personLeaveVisibleIds } from "@/lib/performance/leave";
import {
  normalizeLeaveFields,
  parseLeaveRangeRefs,
  parseLeaveReason,
  type LeaveReason,
} from "@/lib/performance/leaveRanges";
import { bumpCacheVersion } from "@/lib/settings";

function utcDate(onDate: string): Date {
  return new Date(onDate + "T00:00:00.000Z");
}

function toDay(row: {
  id: number;
  jiraUserId: number;
  onDate: Date;
  reason?: string | null;
  otherNote?: string | null;
  jiraUser: { name: string };
}) {
  return {
    id: row.id,
    jiraUserId: row.jiraUserId,
    onDate: row.onDate.toISOString().slice(0, 10),
    name: row.jiraUser.name,
    reason: parseLeaveReason(row.reason) ?? "annual",
    otherNote: row.otherNote ?? "",
  };
}

function leaveDays() {
  return (prisma as { personLeaveDay?: typeof prisma.personLeaveDay }).personLeaveDay;
}

function staleClientResponse() {
  return NextResponse.json(
    {
      success: false,
      message:
        "Prisma client is stale (missing personLeaveDay). Restart `npm run dev` after `npx prisma generate`, then `npx prisma migrate deploy`.",
    },
    { status: 503 }
  );
}

async function requireLeaveActor() {
  const user = await getCurrentUser();
  if (!user || !canManagePersonLeave(user)) return null;
  return user;
}

async function leaveScopeFor(actor: User): Promise<number[] | null> {
  if (hasPermission(actor, "manage_users")) return null;
  const { visibleIds } = await loadActorContext(actor);
  return personLeaveVisibleIds(actor, visibleIds);
}

function dbErrorResponse(err: unknown) {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2021") {
    return NextResponse.json(
      {
        success: false,
        message: "Table person_leave_days is missing. Run `npx prisma migrate deploy`.",
      },
      { status: 503 }
    );
  }
  // Prisma messages carry query and schema detail; keep them in the server log.
  console.error("[person-leave] request failed:", err);
  return NextResponse.json({ success: false, message: "Failed to load leave days." }, { status: 500 });
}

function resolveReasonFields(
  rawReason: unknown,
  rawNote: unknown,
  { defaultAnnual }: { defaultAnnual: boolean }
): { reason: LeaveReason; otherNote: string } | { error: string } {
  const parsed = parseLeaveReason(rawReason);
  const reason = parsed ?? (defaultAnnual && (rawReason == null || rawReason === "") ? "annual" : null);
  if (!reason) return { error: "`reason` must be annual, sick, maternity, or other." };
  const fields = normalizeLeaveFields(reason, rawNote);
  if (fields.error) return { error: fields.error };
  return { reason, otherNote: fields.otherNote };
}

export async function GET() {
  const actor = await requireLeaveActor();
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const days = leaveDays();
  if (!days) return staleClientResponse();

  const scope = await leaveScopeFor(actor);
  const where = scope === null ? undefined : { jiraUserId: { in: scope } };

  try {
    const rows = await days.findMany({
      where,
      include: { jiraUser: { select: { name: true } } },
      orderBy: { onDate: "desc" },
    });
    return NextResponse.json({ success: true, days: rows.map(toDay) });
  } catch (err) {
    console.error("person-leave GET", err);
    return dbErrorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  const actor = await requireLeaveActor();
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: {
    jiraUserId?: unknown;
    onDate?: unknown;
    startDate?: unknown;
    endDate?: unknown;
    reason?: unknown;
    otherNote?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  const jiraUserId = Number(body.jiraUserId);
  const startRaw = typeof body.startDate === "string" ? body.startDate : "";
  const endRaw = typeof body.endDate === "string" ? body.endDate : "";
  const onDate = typeof body.onDate === "string" ? body.onDate : "";
  const rangeMode = Boolean(startRaw || endRaw);
  const startDate = rangeMode ? startRaw : onDate;
  const endDate = rangeMode ? endRaw || startRaw : onDate;
  if (
    !Number.isInteger(jiraUserId) ||
    jiraUserId <= 0 ||
    !isValidDateStr(startDate) ||
    !isValidDateStr(endDate)
  ) {
    return NextResponse.json(
      {
        success: false,
        message:
          "`jiraUserId` and either `onDate` or `startDate`+`endDate` (YYYY-MM-DD) are required.",
      },
      { status: 422 }
    );
  }
  if (endDate < startDate) {
    return NextResponse.json(
      { success: false, message: "`endDate` must be on or after `startDate`." },
      { status: 422 }
    );
  }
  const ymds = enumerateInclusiveYmd(startDate, endDate);
  if (ymds.length > MAX_LEAVE_RANGE_DAYS) {
    return NextResponse.json(
      {
        success: false,
        message: `Leave range is at most ${MAX_LEAVE_RANGE_DAYS} calendar days.`,
      },
      { status: 422 }
    );
  }

  const resolved = resolveReasonFields(body.reason, body.otherNote, { defaultAnnual: true });
  if ("error" in resolved) {
    return NextResponse.json({ success: false, message: resolved.error }, { status: 422 });
  }

  const days = leaveDays();
  if (!days) return staleClientResponse();

  const jiraUser = await prisma.jiraUser.findUnique({
    where: { id: jiraUserId },
    select: { id: true },
  });
  if (!jiraUser) {
    return NextResponse.json(
      { success: false, message: "`jiraUserId` does not exist." },
      { status: 422 }
    );
  }

  const scope = await leaveScopeFor(actor);
  if (!jiraUserInLeaveScope(scope, jiraUserId)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  try {
    for (const ymd of ymds) {
      const onDateUtc = utcDate(ymd);
      await days.upsert({
        where: { jiraUserId_onDate: { jiraUserId, onDate: onDateUtc } },
        create: {
          jiraUserId,
          onDate: onDateUtc,
          reason: resolved.reason,
          otherNote: resolved.otherNote,
        },
        update: { reason: resolved.reason, otherNote: resolved.otherNote },
      });
    }

    const version = await bumpCacheVersion();
    await prisma.auditLog.create({
      data: {
        userId: actor.id,
        action: "performance.person_leave_updated",
        details: JSON.stringify({
          op: "upsert",
          jiraUserId,
          startDate,
          endDate,
          reason: resolved.reason,
          otherNote: resolved.otherNote,
          calendarDays: ymds.length,
          cacheVersion: version,
        }),
      },
    });
    return NextResponse.json({
      success: true,
      saved: ymds.length,
      startDate,
      endDate,
      reason: resolved.reason,
      cache: { version },
    });
  } catch (err) {
    console.error("person-leave POST", err);
    return dbErrorResponse(err);
  }
}

export async function PATCH(req: NextRequest) {
  const actor = await requireLeaveActor();
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { reason?: unknown; otherNote?: unknown; ranges?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  const resolved = resolveReasonFields(body.reason, body.otherNote, { defaultAnnual: false });
  if ("error" in resolved) {
    return NextResponse.json({ success: false, message: resolved.error }, { status: 422 });
  }
  const ranges = parseLeaveRangeRefs(body.ranges);
  if (!ranges) {
    return NextResponse.json(
      { success: false, message: "`ranges` must be a non-empty list of person date windows." },
      { status: 422 }
    );
  }

  const days = leaveDays();
  if (!days) return staleClientResponse();

  const scope = await leaveScopeFor(actor);
  for (const r of ranges) {
    if (!jiraUserInLeaveScope(scope, r.jiraUserId)) {
      return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
    }
  }

  try {
    let updated = 0;
    for (const r of ranges) {
      const result = await days.updateMany({
        where: {
          jiraUserId: r.jiraUserId,
          onDate: { gte: utcDate(r.startDate), lte: utcDate(r.endDate) },
        },
        data: { reason: resolved.reason, otherNote: resolved.otherNote },
      });
      updated += Number(result.count) || 0;
    }

    const version = await bumpCacheVersion();
    await prisma.auditLog.create({
      data: {
        userId: actor.id,
        action: "performance.person_leave_updated",
        details: JSON.stringify({
          op: "patch",
          reason: resolved.reason,
          otherNote: resolved.otherNote,
          ranges,
          updated,
          cacheVersion: version,
        }),
      },
    });
    return NextResponse.json({ success: true, updated, cache: { version } });
  } catch (err) {
    console.error("person-leave PATCH", err);
    return dbErrorResponse(err);
  }
}

export async function DELETE(req: NextRequest) {
  const actor = await requireLeaveActor();
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const idParam = Number(req.nextUrl.searchParams.get("id"));
  let body: { id?: unknown; ranges?: unknown } | null = null;
  if (!(Number.isInteger(idParam) && idParam > 0)) {
    try {
      body = await req.json();
    } catch {
      body = null;
    }
  }

  const days = leaveDays();
  if (!days) return staleClientResponse();

  if (body && Array.isArray(body.ranges)) {
    const ranges = parseLeaveRangeRefs(body.ranges);
    if (!ranges) {
      return NextResponse.json(
        { success: false, message: "`ranges` must be a non-empty list of person date windows." },
        { status: 422 }
      );
    }
    const scope = await leaveScopeFor(actor);
    for (const r of ranges) {
      if (!jiraUserInLeaveScope(scope, r.jiraUserId)) {
        return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
      }
    }
    try {
      let deleted = 0;
      for (const r of ranges) {
        const result = await days.deleteMany({
          where: {
            jiraUserId: r.jiraUserId,
            onDate: { gte: utcDate(r.startDate), lte: utcDate(r.endDate) },
          },
        });
        deleted += Number(result.count) || 0;
      }
      const version = await bumpCacheVersion();
      await prisma.auditLog.create({
        data: {
          userId: actor.id,
          action: "performance.person_leave_updated",
          details: JSON.stringify({ op: "delete_ranges", ranges, deleted, cacheVersion: version }),
        },
      });
      return NextResponse.json({ success: true, deleted, cache: { version } });
    } catch (err) {
      console.error("person-leave DELETE ranges", err);
      return dbErrorResponse(err);
    }
  }

  let id = idParam;
  if (!Number.isInteger(id) || id <= 0) {
    id = Number(body?.id);
  }
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ success: false, message: "`id` is required." }, { status: 422 });
  }

  try {
    const existing = await days.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ success: false, message: "Leave day not found." }, { status: 404 });
    }

    const scope = await leaveScopeFor(actor);
    if (!jiraUserInLeaveScope(scope, existing.jiraUserId)) {
      return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
    }

    await days.delete({ where: { id: existing.id } });

    const version = await bumpCacheVersion();
    await prisma.auditLog.create({
      data: {
        userId: actor.id,
        action: "performance.person_leave_updated",
        details: JSON.stringify({
          op: "delete",
          id: existing.id,
          jiraUserId: existing.jiraUserId,
          onDate: existing.onDate.toISOString().slice(0, 10),
          cacheVersion: version,
        }),
      },
    });
    return NextResponse.json({ success: true, deleted: 1, cache: { version } });
  } catch (err) {
    console.error("person-leave DELETE", err);
    return dbErrorResponse(err);
  }
}
