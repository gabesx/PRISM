import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { cached } from "@/lib/performance/cache";
import { buildGithubRosterMappingPayload } from "@/lib/scm/githubRoster";
import { bumpCacheVersion, getSetting } from "@/lib/settings";

export async function GET(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  // Was a full org-member GraphQL crawl + commit-identity scan on every page
  // view; `bumpCacheVersion()` already fires from the link/unlink handlers
  // below, so a change shows up immediately without waiting out the TTL.
  const refresh = req.nextUrl.searchParams.get("refresh") === "true";
  const ttlMinutes = Number(await getSetting("performance.cache_minutes_github_roster")) || 10;
  const { value: payload } = await cached(
    "performance:github_roster_mapping",
    ttlMinutes,
    refresh,
    buildGithubRosterMappingPayload
  );
  return NextResponse.json({ success: true, ...payload });
}

export async function POST(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { links?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }

  if (!Array.isArray(body.links) || body.links.length === 0) {
    return NextResponse.json(
      { success: false, message: "`links` array is required." },
      { status: 422 }
    );
  }

  let updated = 0;
  for (const raw of body.links) {
    if (!raw || typeof raw !== "object") continue;

    const link = raw as {
      rosterMemberId?: unknown;
      githubLogin?: unknown;
      githubUserId?: unknown;
    };
    const rosterMemberId = Number(link.rosterMemberId);
    const githubLogin = typeof link.githubLogin === "string" ? link.githubLogin.trim() : "";
    if (!Number.isInteger(rosterMemberId) || rosterMemberId <= 0 || !githubLogin) continue;

    const githubUserId =
      typeof link.githubUserId === "string" ? link.githubUserId.trim() || null : null;
    const existingLink = await prisma.squadRosterMember.findFirst({
      where: {
        githubLogin: { equals: githubLogin, mode: "insensitive" },
        NOT: { id: rosterMemberId },
      },
      select: { id: true },
    });
    if (existingLink) continue;

    const result = await prisma.squadRosterMember.updateMany({
      where: { id: rosterMemberId },
      data: { githubLogin, githubUserId },
    });
    updated += result.count;
  }

  let version: number | null = null;
  if (updated > 0) {
    version = await bumpCacheVersion();
    await prisma.auditLog.create({
      data: {
        userId: actor.id,
        action: "performance.github_roster_linked",
        details: JSON.stringify({ updated, cacheVersion: version }),
      },
    });
  }

  return NextResponse.json({ success: true, updated, cache: { version } });
}

export async function DELETE(req: NextRequest) {
  const actor = await requirePermission("manage_users");
  if (!actor) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const rosterMemberId = Number(req.nextUrl.searchParams.get("rosterMemberId"));
  if (!Number.isInteger(rosterMemberId) || rosterMemberId <= 0) {
    return NextResponse.json(
      { success: false, message: "`rosterMemberId` is required." },
      { status: 422 }
    );
  }

  const result = await prisma.squadRosterMember.updateMany({
    where: { id: rosterMemberId },
    data: { githubLogin: null, githubUserId: null },
  });
  if (result.count === 0) {
    return NextResponse.json({ success: false, message: "Member not found." }, { status: 404 });
  }

  const version = await bumpCacheVersion();
  await prisma.auditLog.create({
    data: {
      userId: actor.id,
      action: "performance.github_roster_unlinked",
      details: JSON.stringify({ rosterMemberId, cacheVersion: version }),
    },
  });

  return NextResponse.json({ success: true, cache: { version } });
}
