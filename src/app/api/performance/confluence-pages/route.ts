import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import {
  loadConfluencePersonPageList,
  getAtlassianSiteCreds,
  isConfluenceEnabled,
} from "@/lib/performance/confluence";
import { privateCacheControl } from "@/lib/performance/cache";

export const maxDuration = 120;

// The Confluence pages a single person created / last-updated in [start, end] —
// the drill-down behind a Created/Updated cell on the team dashboard. Same
// attribution as the dashboard counts, restricted to the actor's scope.
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q, { endDefaultsToToday: true });
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;
  const userId = Number(q.get("user_id"));
  if (!Number.isInteger(userId)) {
    return NextResponse.json({ success: false, message: "`user_id` is required." }, { status: 422 });
  }
  const kind = q.get("kind") === "updated" ? "updated" : "created";

  if (!(await isConfluenceEnabled())) {
    return NextResponse.json({ success: true, enabled: false, kind, pages: [] });
  }
  const creds = await getAtlassianSiteCreds();
  if (!creds) {
    return NextResponse.json({ success: true, enabled: true, configured: false, kind, pages: [] });
  }

  try {
    const { cfg, jiraUsers, visibleIds } = await loadActorContext(user);

    const target = jiraUsers.find((u) => u.id === userId);
    if (!target || (visibleIds !== null && !visibleIds.includes(target.id))) {
      return NextResponse.json({ success: false, message: "No data found for this user." }, { status: 404 });
    }
    if (!target.jiraAccountId) {
      return NextResponse.json({ success: true, enabled: true, configured: true, kind, pages: [] });
    }

    const lists = await loadConfluencePersonPageList(startDate, endDate, target.jiraAccountId, creds.url);
    const items = kind === "updated" ? lists.updated : lists.created;
    const pages = items.map((p) => ({ id: p.id, title: p.title, url: p.webui, date: p.date }));

    return NextResponse.json(
      {
        success: true,
        enabled: true,
        configured: true,
        kind,
        user: { id: target.id, name: target.name },
        period: { start_date: startDate, end_date: endDate },
        pages,
      },
      { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesUserDetail) } }
    );
  } catch (error) {
    console.error("Confluence pages drill-down failed:", error);
    return NextResponse.json({ success: false, message: "Failed to load pages." }, { status: 500 });
  }
}
