import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { canManageAccount } from "@/lib/roles/delegation";
import { prisma } from "@/lib/db";
import { bumpCacheVersion } from "@/lib/settings";

export async function GET() {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const users = await prisma.user.findMany({
    where: { deletedAt: null, isActive: true },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      performanceRolesScope: true,
      performanceTribesScope: true,
      performanceJiraUserIdsScope: true,
    },
    orderBy: { name: "asc" },
  });
  return NextResponse.json({ success: true, users });
}

export async function POST(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: {
    userId?: number;
    restricted?: boolean;
    roles?: unknown;
    tribes?: unknown;
    jiraUserIds?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  const userId = Number(body.userId);
  if (!Number.isInteger(userId)) {
    return NextResponse.json({ success: false, message: "`userId` is required." }, { status: 422 });
  }
  const target = await prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
  if (!target) {
    return NextResponse.json({ success: false, message: "User not found." }, { status: 404 });
  }

  // Delegation guards: a non-admin cannot edit their own scope, nor the scope of an account that holds administration rights.
  if (actor.role !== "admin") {
    if (target.id === actor.id) return NextResponse.json({ success: false, message: "You can't change your own visibility scope." }, { status: 403 });
    const verdict = await canManageAccount(actor, target);
    if (!verdict.ok) return NextResponse.json({ success: false, message: verdict.message }, { status: 403 });
  }

  const asStringArray = (v: unknown): string[] =>
    Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter(Boolean) : [];
  const asIntArray = (v: unknown): number[] =>
    Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n)) : [];

  // PRD §2.4 semantics: null = unrestricted; arrays (possibly empty) = restricted.
  const restricted = Boolean(body.restricted);
  const rolesScope = restricted ? JSON.stringify(asStringArray(body.roles)) : null;
  const tribesScope = restricted ? JSON.stringify(asStringArray(body.tribes)) : null;
  const idsScope = restricted ? JSON.stringify(asIntArray(body.jiraUserIds)) : null;

  await prisma.user.update({
    where: { id: userId },
    data: {
      performanceRolesScope: rolesScope,
      performanceTribesScope: tribesScope,
      performanceJiraUserIdsScope: idsScope,
    },
  });

  // PRD §2.5 — saving must invalidate the entire performance cache + emit an audit event.
  const version = await bumpCacheVersion();
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "performance.visibility_updated",
      details: JSON.stringify({
        targetUserId: userId,
        restricted,
        rolesScope,
        tribesScope,
        idsScope,
        cacheVersion: version,
      }),
    },
  });

  return NextResponse.json({ success: true, cache: { version } });
}
