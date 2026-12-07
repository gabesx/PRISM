import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { isQaUser, loadIssuesCached } from "@/lib/performance/issues";
import { qualityAttributionFor, qualityItems } from "@/lib/performance/team";
import { isSelfJiraUser } from "@/lib/performance/visibility";
import { getSetting } from "@/lib/settings";
import { CACHE_STORE_NAME, privateCacheControl } from "@/lib/performance/cache";

export const maxDuration = 120;

// The defects/bugs credited to one person in [start, end] — the drill-down
// behind a Def/Bug cell. Same role-based attribution as the dashboard counts.
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;
  const userId = Number(q.get("user_id"));
  if (!Number.isInteger(userId)) {
    return NextResponse.json({ success: false, message: "`user_id` is required." }, { status: 422 });
  }
  // "defect" | "bug" for a single type; "all" (or absent) returns both, tagged.
  const kindParam = q.get("kind");
  const kind = kindParam === "bug" ? "bug" : kindParam === "defect" ? "defect" : "all";
  const refresh = q.get("refresh") === "true";

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);

    const target = jiraUsers.find((u) => u.id === userId);
    // Out-of-scope / missing → 404 (no enumeration), same as the detail route.
    if (!target || (visibleIds !== null && !visibleIds.includes(target.id) && !(await isSelfJiraUser(user, target.id)))) {
      return NextResponse.json({ success: false, message: "No data found for this user." }, { status: 404 });
    }

    // QA/TE: name on reporter or owner. Everyone else: assignee or owner.
    const division = roster.divisionOf.get(target.id) ?? target.role;
    const isQa = isQaUser(division, target.role, cfg);
    const attribution = qualityAttributionFor(isQa);

    // Shared issues_raw layer (loadIssuesCached) — the same full-period issue
    // set regardless of which person's drill-down triggered it (per-person
    // filtering happens below), so every route reading this window shares
    // one cache entry, not just reported-detail.
    const { value: loaded, refreshed, version } = await loadIssuesCached(cfg, startDate, endDate, refresh);
    const { issues } = loaded;
    const tagged = (k: "defect" | "bug") =>
      qualityItems(target.name, issues, k === "bug" ? cfg.bugIssueTypeNames : cfg.defectIssueTypeNames, {
        attribution,
        userId: target.id,
      }).map((it) => ({ ...it, kind: k }));
    const items = (kind === "all" ? [...tagged("defect"), ...tagged("bug")] : tagged(kind)).sort((a, b) =>
      (a.date ?? "") < (b.date ?? "") ? 1 : (a.date ?? "") > (b.date ?? "") ? -1 : 0
    );
    const jiraUrl = String((await getSetting<string>("jira.url")) ?? "").replace(/\/+$/, "");

    return NextResponse.json(
      {
        success: true,
        kind,
        user: { id: target.id, name: target.name },
        period: { start_date: startDate, end_date: endDate },
        items,
        jira_base_url: jiraUrl || null,
        ac_labels: cfg.acRelatedLabels,
        non_ac_labels: cfg.nonAcRelatedLabels,
        attribution,
        refreshed,
        cache: { store: CACHE_STORE_NAME, version },
      },
      { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesUserDetail) } }
    );
  } catch (error) {
    console.error("Quality items drill-down failed:", error);
    return NextResponse.json({ success: false, message: "Failed to load items." }, { status: 500 });
  }
}
