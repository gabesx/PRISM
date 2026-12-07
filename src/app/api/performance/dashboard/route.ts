import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { loadActorContext } from "@/lib/performance/actor";
import { loadScmDashboard } from "@/lib/performance/scmDashboardQuery";
import { CACHE_STORE_NAME, privateCacheControl } from "@/lib/performance/cache";
import { addUtcDays, parseOptionalYmd } from "@/lib/performance/dateRange";
import { todayStr } from "@/lib/performance/dates";

/**
 * This route predates `parseYmdRange` and still differs from it in one way that
 * is deliberate: both params are optional, defaulting to a trailing 28-day
 * window, because the dashboard is linkable without any query string.
 *
 * What was not deliberate is what it used to do with input it could not read —
 * an unparseable `start_date` fell back to the same default, so a typo'd or
 * truncated date silently returned "now − 27 days" of data under the caller's
 * own date label. Absent still means default; present-but-malformed is a 422,
 * as it is everywhere else.
 *
 * End dates are inclusive of the whole requested UTC day so this route and
 * `/api/performance/events` share one SCM window cache key.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  if (!canViewEngineeringSections(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const q = req.nextUrl.searchParams;
  const endParsed = parseOptionalYmd(q.get("end_date"));
  if (endParsed.kind === "invalid") {
    return NextResponse.json({ success: false, message: "`end_date` is not a date." }, { status: 422 });
  }
  const endYmd = endParsed.kind === "ok" ? endParsed.ymd : todayStr();
  const startParsed = parseOptionalYmd(q.get("start_date"));
  if (startParsed.kind === "invalid") {
    return NextResponse.json({ success: false, message: "`start_date` is not a date." }, { status: 422 });
  }
  const startYmd = startParsed.kind === "ok" ? startParsed.ymd : addUtcDays(endYmd, -27);
  if (startYmd > endYmd) {
    return NextResponse.json({ success: false, message: "`start_date` must be <= `end_date`." }, { status: 422 });
  }

  const division = (q.get("division") ?? "").trim() || null;
  const personIdRaw = Number(q.get("person_id"));
  const personId = Number.isInteger(personIdRaw) && personIdRaw > 0 ? personIdRaw : null;
  const refresh = q.get("refresh") === "true";

  // Visibility scoping + caching both live inside loadScmDashboard now (§5) —
  // it caches the expensive unscoped SCM read once per date window (shared
  // with Events) and applies this actor's scope after that read.
  const actorCtx = await loadActorContext(user);
  const start = new Date(`${startYmd}T00:00:00.000Z`);
  const end = new Date(`${endYmd}T23:59:59.999Z`);
  const { refreshed, cacheVersion, ...payload } = await loadScmDashboard({
    actor: actorCtx,
    start,
    end,
    startYmd,
    endYmd,
    division,
    personId,
    refresh,
  });

  // `truncation` rides along in the payload — see scmRowCap.ts.
  return NextResponse.json(
    {
      success: true,
      ...payload,
      refreshed,
      cache: { store: CACHE_STORE_NAME, version: cacheVersion },
    },
    { headers: { "Cache-Control": privateCacheControl(actorCtx.cfg.cacheMinutesTeam) } }
  );
}
