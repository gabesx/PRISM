import { NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { prisma } from "@/lib/db";
import { loadActorContext } from "@/lib/performance/actor";
import { privateCacheControl } from "@/lib/performance/cache";
import { getSetting } from "@/lib/settings";

// Lightweight: whether the actor sees everyone (so the department filter is
// offered) and the list of departments to choose from.
export async function GET() {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  if (!canViewEngineeringSections(user.role)) {
    return NextResponse.json({ success: false, message: "You don't have access to trends." }, { status: 403 });
  }

  const [{ visibleIds }, members] = await Promise.all([
    loadActorContext(user),
    prisma.squadRosterMember.findMany({ select: { division: true } }),
  ]);
  const departments = [...new Set(members.map((m) => m.division).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  );

  const ttlMinutes = Number(await getSetting("performance.cache_minutes_filter_options")) || 60;

  // null = the actor sees everyone, so the department filter is offered.
  return NextResponse.json(
    { success: true, unrestricted: visibleIds === null, departments },
    { headers: { "Cache-Control": privateCacheControl(ttlMinutes) } }
  );
}
