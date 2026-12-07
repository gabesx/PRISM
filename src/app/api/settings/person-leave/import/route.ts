import { Prisma, type User } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";

import { canManagePersonLeave, getCurrentUser, hasPermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { loadActorContext } from "@/lib/performance/actor";
import { enumerateInclusiveYmd } from "@/lib/performance/dates";
import { jiraUserInLeaveScope, personLeaveVisibleIds } from "@/lib/performance/leave";
import {
  LEAVE_CSV_ERROR_CAP,
  LEAVE_CSV_MAX_BYTES,
  parseLeaveCsv,
  type LeaveCsvRowError,
} from "@/lib/performance/leaveCsv";
import { bumpCacheVersion } from "@/lib/settings";

function utcDate(onDate: string): Date {
  return new Date(onDate + "T00:00:00.000Z");
}

function leaveDays() {
  return (prisma as { personLeaveDay?: typeof prisma.personLeaveDay }).personLeaveDay;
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

async function readCsvText(req: NextRequest): Promise<string | null> {
  if (req.headers.get("content-type")?.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    return file instanceof Blob ? file.text() : null;
  }

  const body: unknown = await req.json();
  if (
    body === null ||
    typeof body !== "object" ||
    !("csv" in body) ||
    typeof body.csv !== "string"
  ) {
    return null;
  }
  return body.csv;
}

export async function POST(req: NextRequest) {
  const actor = await requireLeaveActor();
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let text: string | null;
  try {
    text = await readCsvText(req);
  } catch {
    text = null;
  }
  if (!text) {
    return NextResponse.json(
      { success: false, message: "CSV text is required." },
      { status: 400 }
    );
  }
  if (Buffer.byteLength(text, "utf8") > LEAVE_CSV_MAX_BYTES) {
    return NextResponse.json(
      { success: false, message: "CSV is at most 1 MB." },
      { status: 413 }
    );
  }

  const days = leaveDays();
  if (!days) return staleClientResponse();

  const scope = await leaveScopeFor(actor);

  try {
    const people = await prisma.jiraUser.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        ...(scope === null ? {} : { id: { in: scope } }),
      },
      select: { id: true, name: true },
    });
    const parsed = parseLeaveCsv(text, people);
    if (parsed.kind === "header") {
      return NextResponse.json(
        { success: false, message: parsed.message },
        { status: 422 }
      );
    }

    const errors: LeaveCsvRowError[] = [...parsed.errors];
    let savedRanges = 0;
    let savedDays = 0;

    for (const row of parsed.rows) {
      if (!jiraUserInLeaveScope(scope, row.jiraUserId)) {
        errors.push({ row: row.row, message: "Forbidden for this person." });
        continue;
      }

      const ymds = enumerateInclusiveYmd(row.startDate, row.endDate);
      let rangeSaved = true;
      try {
        for (const ymd of ymds) {
          const onDate = utcDate(ymd);
          await days.upsert({
            where: {
              jiraUserId_onDate: {
                jiraUserId: row.jiraUserId,
                onDate,
              },
            },
            create: {
              jiraUserId: row.jiraUserId,
              onDate,
              reason: row.reason,
              otherNote: row.otherNote,
            },
            update: {
              reason: row.reason,
              otherNote: row.otherNote,
            },
          });
          savedDays += 1;
        }
      } catch (err) {
        rangeSaved = false;
        console.error("[person-leave] import row failed:", err);
        errors.push({ row: row.row, message: "Failed to save leave range." });
      }
      if (rangeSaved) savedRanges += 1;
    }

    const errorCount = errors.length;
    if (savedDays === 0) {
      return NextResponse.json({
        success: true,
        savedRanges,
        savedDays,
        errorCount,
        errors: errors.slice(0, LEAVE_CSV_ERROR_CAP),
      });
    }

    const version = await bumpCacheVersion();
    await prisma.auditLog.create({
      data: {
        userId: actor.id,
        action: "performance.person_leave_updated",
        details: JSON.stringify({
          op: "csv_import",
          savedRanges,
          savedDays,
          errorCount,
          cacheVersion: version,
        }),
      },
    });

    return NextResponse.json({
      success: true,
      savedRanges,
      savedDays,
      errorCount,
      errors: errors.slice(0, LEAVE_CSV_ERROR_CAP),
      cache: { version },
    });
  } catch (err) {
    console.error("person-leave import POST", err);
    return dbErrorResponse(err);
  }
}
