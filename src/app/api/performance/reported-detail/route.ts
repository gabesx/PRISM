import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { isQaUser, loadIssuesCached } from "@/lib/performance/issues";
import { bugDefectMatchesUser, qualityAttributionFor } from "@/lib/performance/team";
import {
  CHANGELOG_ISSUE_CAP,
  getJiraCreds,
  resolveChangelogDurations,
} from "@/lib/performance/jira";
import { toDetailIssue } from "@/lib/performance/userDetail";
import { isSelfJiraUser } from "@/lib/performance/visibility";
import { getSetting } from "@/lib/settings";
import { CACHE_STORE_NAME, cached, privateCacheControl } from "@/lib/performance/cache";

// Changelog walk (status logs) can be slow; give it room.
export const maxDuration = 120;

// The full issue detail for the bugs & defects a person reported — the same
// rich shape as /users/[id]/performance, scoped by reporter, for the Bug &
// Defects drill-down modal.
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
  const refresh = q.get("refresh") === "true";

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);
    const target = jiraUsers.find((u) => u.id === userId);
    if (!target || (visibleIds !== null && !visibleIds.includes(target.id) && !(await isSelfJiraUser(user, target.id)))) {
      return NextResponse.json({ success: false, message: "No data found for this user." }, { status: 404 });
    }

    const division = roster.divisionOf.get(target.id) ?? target.role;
    const isQa = isQaUser(division, target.role, cfg);
    const attribution = qualityAttributionFor(isQa);

    // The changelog walk (up to CHANGELOG_ISSUE_CAP issues, HTTP fan-out to
    // Jira Cloud) used to run on every single request — the only one of the
    // four changelog-walking routes with no outer cache at all. Wrapped here
    // the same way the others already are, keyed by attribution too since
    // that changes which issues are even in `items`.
    const logicalKey = `performance:reported_detail:${target.id}:${startDate}:${endDate ?? ""}:${attribution}`;
    const { value: items, refreshed, version } = await cached(
      logicalKey,
      cfg.cacheMinutesUserDetail,
      refresh,
      async () => {
        const { value: loaded } = await loadIssuesCached(cfg, startDate, endDate, refresh);
        const { issues } = loaded;
        const defect = cfg.defectIssueTypeNames.map((t) => t.toLowerCase());
        const bug = cfg.bugIssueTypeNames.map((t) => t.toLowerCase());
        const seen = new Set<string>();
        const mine: { issue: (typeof issues)[number]; kind: "defect" | "bug" }[] = [];
        for (const issue of issues) {
          if (!issue.typeName || !bugDefectMatchesUser(issue, target, attribution)) continue;
          const type = issue.typeName.toLowerCase();
          const kind = defect.includes(type) ? "defect" : bug.includes(type) ? "bug" : null;
          if (!kind || seen.has(issue.issueKey)) continue;
          seen.add(issue.issueKey);
          mine.push({ issue, kind });
        }
        mine.sort((a, b) => {
          const ka = a.issue.createdDate ?? a.issue.updatedDate ?? "";
          const kb = b.issue.createdDate ?? b.issue.updatedDate ?? "";
          return kb.localeCompare(ka);
        });

        const built = mine.map(({ issue, kind }) => ({
          ...toDetailIssue(issue, cfg),
          kind,
          severity: issue.severityName?.trim() || null,
          priority: issue.priorityName?.trim() || null,
          reporter: issue.reporterName ?? null,
          service: issue.serviceName?.trim() || null,
          parentKey: issue.parentKey?.trim() || null,
          parentSummary: issue.parentSummary?.trim() || null,
          labels: issue.labels ?? [],
        }));

        // Status logs via changelog (same gate/cap as the user-detail route).
        if (cfg.useJiraChangelogInProgress) {
          const creds = await getJiraCreds();
          if (creds) {
            const batch = built.slice(0, CHANGELOG_ISSUE_CAP).map((i) => ({
              issueKey: i.issue_key,
              createdIso: i.created_date ? `${i.created_date}T00:00:00Z` : null,
              fallbackSeconds: i.in_progress_duration_seconds,
            }));
            const resolved = await resolveChangelogDurations(creds, batch, cfg);
            for (const i of built) {
              const r = resolved.get(i.issue_key);
              if (r) i.status_log = r.statusLog;
            }
          }
        }
        return built;
      }
    );

    const jiraUrl = String((await getSetting<string>("jira.url")) ?? "").replace(/\/+$/, "");
    return NextResponse.json(
      {
        success: true,
        user: { id: target.id, name: target.name },
        period: { start_date: startDate, end_date: endDate },
        items,
        jira_base_url: jiraUrl || null,
        attribution,
        refreshed,
        cache: { store: CACHE_STORE_NAME, version },
      },
      { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesUserDetail) } }
    );
  } catch (error) {
    console.error("Reported detail failed:", error);
    return NextResponse.json({ success: false, message: "Failed to load reported detail." }, { status: 500 });
  }
}
