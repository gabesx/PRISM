import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { bumpCacheVersion } from "@/lib/settings";

// Settings → Squad roster (PRD §2.4 "squad" pool, §6.3 division maps).
// Changes affect visibility + QA classification → flush cache + audit.
// Remove/edit only touch this app's roster table — never Atlassian.

export async function GET() {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const members = await prisma.squadRosterMember.findMany({ orderBy: { name: "asc" } });
  return NextResponse.json({ success: true, members });
}

export async function POST(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: {
    id?: number;
    name?: string;
    jiraAccountId?: string | null;
    email?: string | null;
    division?: string;
    tribe?: string | null;
    squad?: string | null;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  const name = (body.name ?? "").trim();
  const division = (body.division ?? "").trim();
  if (!name || !division) {
    return NextResponse.json(
      { success: false, message: "`name` and `division` are required." },
      { status: 422 }
    );
  }
  const data = {
    name,
    division,
    jiraAccountId: (body.jiraAccountId ?? "").trim() || null,
    email: (body.email ?? "").trim() || null,
    tribe: (body.tribe ?? "").trim() || null,
    squad: (body.squad ?? "").trim() || null,
  };

  let member;
  if (body.id != null) {
    const existing = await prisma.squadRosterMember.findUnique({ where: { id: Number(body.id) } });
    if (!existing) {
      return NextResponse.json({ success: false, message: "Member not found." }, { status: 404 });
    }
    member = await prisma.squadRosterMember.update({ where: { id: existing.id }, data });
  } else {
    member = await prisma.squadRosterMember.create({ data });
  }

  const version = await bumpCacheVersion();
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "performance.squad_roster_updated",
      details: JSON.stringify({ memberId: member.id, ...data, cacheVersion: version }),
    },
  });
  return NextResponse.json({ success: true, member, cache: { version } });
}

// Bulk upsert — used by "Prefill from Jira group/team". Matches existing
// members by jiraAccountId (else by name), so re-importing a group updates
// divisions/squads rather than duplicating rows.
export async function PUT(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: {
    members?: {
      name?: string;
      jiraAccountId?: string | null;
      email?: string | null;
      division?: string;
      tribe?: string | null;
      squad?: string | null;
    }[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  if (!Array.isArray(body.members) || body.members.length === 0) {
    return NextResponse.json(
      { success: false, message: "`members` array is required." },
      { status: 422 }
    );
  }

  let created = 0;
  let updated = 0;
  for (const raw of body.members) {
    const name = (raw.name ?? "").trim();
    const division = (raw.division ?? "").trim();
    if (!name || !division) continue; // skip incomplete rows
    const data = {
      name,
      division,
      jiraAccountId: (raw.jiraAccountId ?? "").trim() || null,
      email: (raw.email ?? "").trim() || null,
      tribe: (raw.tribe ?? "").trim() || null,
      squad: (raw.squad ?? "").trim() || null,
    };
    const existing = data.jiraAccountId
      ? await prisma.squadRosterMember.findFirst({ where: { jiraAccountId: data.jiraAccountId } })
      : await prisma.squadRosterMember.findFirst({ where: { name: data.name } });
    if (existing) {
      await prisma.squadRosterMember.update({ where: { id: existing.id }, data });
      updated++;
    } else {
      await prisma.squadRosterMember.create({ data });
      created++;
    }
  }

  const version = await bumpCacheVersion();
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "performance.squad_roster_bulk_import",
      details: JSON.stringify({ created, updated, cacheVersion: version }),
    },
  });
  return NextResponse.json({ success: true, created, updated, cache: { version } });
}

// Bulk partial update — only applies fields that are present (non-empty strings).
export async function PATCH(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: {
    ids?: number[];
    division?: string;
    tribe?: string;
    squad?: string;
    email?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  const ids = (body.ids ?? []).map(Number).filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) {
    return NextResponse.json({ success: false, message: "`ids` is required." }, { status: 422 });
  }

  const data: {
    division?: string;
    tribe?: string | null;
    squad?: string | null;
    email?: string | null;
  } = {};
  if (typeof body.division === "string" && body.division.trim()) data.division = body.division.trim();
  if (typeof body.tribe === "string") data.tribe = body.tribe.trim() || null;
  if (typeof body.squad === "string") data.squad = body.squad.trim() || null;
  if (typeof body.email === "string") data.email = body.email.trim() || null;

  if (Object.keys(data).length === 0) {
    return NextResponse.json(
      { success: false, message: "Provide at least one field to update (division, tribe, squad, email)." },
      { status: 422 }
    );
  }

  const result = await prisma.squadRosterMember.updateMany({
    where: { id: { in: ids } },
    data,
  });

  const members = await prisma.squadRosterMember.findMany({
    where: { id: { in: ids } },
    orderBy: { name: "asc" },
  });

  const version = await bumpCacheVersion();
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "performance.squad_roster_bulk_updated",
      details: JSON.stringify({ ids, patch: data, updated: result.count, cacheVersion: version }),
    },
  });
  return NextResponse.json({
    success: true,
    updated: result.count,
    members,
    cache: { version },
  });
}

export async function DELETE(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  // Single: ?id=N  |  Bulk: JSON body { ids: number[] }
  let ids: number[] = [];
  const single = Number(req.nextUrl.searchParams.get("id"));
  if (Number.isInteger(single) && single > 0) {
    ids = [single];
  } else {
    try {
      const body = await req.json();
      ids = (body.ids ?? []).map(Number).filter((id: number) => Number.isInteger(id) && id > 0);
    } catch {
      // no body
    }
  }

  if (ids.length === 0) {
    return NextResponse.json(
      { success: false, message: "`id` or `ids` is required." },
      { status: 422 }
    );
  }

  const existing = await prisma.squadRosterMember.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  });
  if (existing.length === 0) {
    return NextResponse.json({ success: false, message: "Member not found." }, { status: 404 });
  }

  await prisma.squadRosterMember.deleteMany({ where: { id: { in: existing.map((e) => e.id) } } });

  const version = await bumpCacheVersion();
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action:
        existing.length === 1
          ? "performance.squad_roster_removed"
          : "performance.squad_roster_bulk_removed",
      details: JSON.stringify({
        memberIds: existing.map((e) => e.id),
        names: existing.map((e) => e.name),
        cacheVersion: version,
      }),
    },
  });
  return NextResponse.json({ success: true, deleted: existing.length, cache: { version } });
}
