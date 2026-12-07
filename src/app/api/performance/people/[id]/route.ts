import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { CACHE_STORE_NAME, cached, privateCacheControl } from "@/lib/performance/cache";
import { buildPersonPage, type PersonPagePayload } from "@/lib/performance/personPage";
import { isSelfJiraUser } from "@/lib/performance/visibility";

/**
 * One payload for the whole People page. It replaces the seven fetches the page
 * used to fire — four of which each re-ran a full `loadIssues` over the same
 * window, and two of which built the entire team's trends so the browser could
 * pick one row out. See `lib/performance/personPage.ts`.
 */

// The changelog walk fans out to Jira inside the cached build (§6.11).
export const maxDuration = 300;

const NOT_FOUND = { success: false, message: "No performance data found for this user." };

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const { id } = await ctx.params;
  const jiraUserId = Number(id);
  if (!Number.isInteger(jiraUserId)) {
    return NextResponse.json(NOT_FOUND, { status: 404 });
  }

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q, { endDefaultsToToday: true });
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;

  try {
    const actorCtx = await loadActorContext(user);
    const target = actorCtx.jiraUsers.find((u) => u.id === jiraUserId);
    // §2.4/§3.3 — missing and out-of-scope are both 404 (no enumeration).
    if (
      !target ||
      (actorCtx.visibleIds !== null &&
        !actorCtx.visibleIds.includes(target.id) &&
        !(await isSelfJiraUser(user, target.id)))
    ) {
      return NextResponse.json(NOT_FOUND, { status: 404 });
    }

    // No actor id in the key — the 404/scope check above already decides
    // whether this actor may see this target at all, and nothing in the
    // build itself depends on who's asking (see personPage.ts), so every
    // authorized viewer of the same person+range now shares one build
    // instead of rebuilding it per viewer.
    const refresh = q.get("refresh") === "true";
    const logicalKey = `performance:person_page_v3:${target.id}:${startDate}:${endDate}`;
    const { value, refreshed, version } = await cached(
      logicalKey,
      actorCtx.cfg.cacheMinutesUserDetail,
      refresh,
      () => buildPersonPage({ ctx: actorCtx, target, startDate, endDate, refresh })
    );

    // Trends/dashboard are engineering surfaces, gated by *this* viewer's
    // role — stripped here rather than baked into the shared build above,
    // same pattern as the Team route's ADMIN_ONLY_ROW_KEYS.
    const scoped: PersonPagePayload = canViewEngineeringSections(user.role)
      ? value
      : { ...value, trends: { github: null, jira: null }, dashboard: null };

    const visibleUsers =
      actorCtx.visibleIds === null
        ? actorCtx.jiraUsers
        : actorCtx.jiraUsers.filter((u) => actorCtx.visibleIds!.includes(u.id));
    const people = [...visibleUsers]
      .map((u) => ({ id: u.id, name: u.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!people.some((p) => p.id === target.id)) people.push({ id: target.id, name: target.name });

    return NextResponse.json(
      {
        success: true,
        ...scoped,
        people,
        refreshed,
        cache: { store: CACHE_STORE_NAME, version },
      },
      { headers: { "Cache-Control": privateCacheControl(actorCtx.cfg.cacheMinutesUserDetail) } }
    );
  } catch (error) {
    console.error("Person page payload failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to load performance data. Please try again." },
      { status: 500 }
    );
  }
}
