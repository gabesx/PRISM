import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { getPerfConfig } from "@/lib/performance/config";
import { privateCacheControl } from "@/lib/performance/cache";
import { getSetting } from "@/lib/settings";
import {
  applyTrackerFilters,
  extractTrackerPeopleOptions,
  getMissingFields,
  missingDescriptionFieldsFor,
  parseExcludedFields,
  parseTrackerParams,
  sortTrackerRows,
  trackerProjectCounts,
  trackerTabCounts,
  trackerYears,
  TRACKER_DESCRIPTION_SYNCED,
  TRACKER_EXCLUDED_FIELDS_SETTING_KEY,
  TRACKER_MISSING_FIELD_KEYS,
  TRACKER_MISSING_FIELD_LABELS,
} from "@/lib/performance/qaTracker";
import { earliestTrackerYear, loadTrackerRows } from "@/lib/performance/qaTrackerData";

export const maxDuration = 60;

const jakartaYearNow = (): number =>
  Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric" }).format(new Date()));

function freshnessLabel(d: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

/** Defect Tracker list: filtered bugs/defects, tab counts, filter options. */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  try {
    const currentYear = jakartaYearNow();
    const params = parseTrackerParams(req.nextUrl.searchParams, currentYear);
    // Server-side gate: the Potentially Deleted tab exists only for administrators, whatever the UI shows.
    const canManageDeletions = user.role === "admin";
    if (params.tab === "potentially_deleted" && !canManageDeletions) {
      return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
    }
    const cfg = await getPerfConfig();
    const labels = { acLabels: cfg.acRelatedLabels, nonAcLabels: cfg.nonAcRelatedLabels };
    const excluded = parseExcludedFields(await getSetting(TRACKER_EXCLUDED_FIELDS_SETTING_KEY));

    // Two disjoint sets: `all` = active issues (everything except confirmed-deleted), `deletedAll` = issues Jira confirmed deleted.
    // Every tab except Deleted Issues, all counts, filters and years are computed from the active set only.
    // `candidates` (potentially deleted) are for administrators only; everyone else gets an empty set and a 0 count.
    const [all, deletedAll, candidates, minYear] = await Promise.all([
      loadTrackerRows(params.year, cfg.bugIssueTypeNames, cfg.defectIssueTypeNames, "active"),
      loadTrackerRows(params.year, cfg.bugIssueTypeNames, cfg.defectIssueTypeNames, "deleted"),
      canManageDeletions ? loadTrackerRows(params.year, cfg.bugIssueTypeNames, cfg.defectIssueTypeNames, "candidates") : Promise.resolve([]),
      earliestTrackerYear(cfg.bugIssueTypeNames, cfg.defectIssueTypeNames),
    ]);
    const onDeletedTab = params.tab === "deleted";
    const onCandidateTab = params.tab === "potentially_deleted";
    const pool = onDeletedTab ? deletedAll : onCandidateTab ? candidates : all;

    const { page, pageSize } = params;
    const base = {
      year: params.year,
      project: params.project,
      excludeProjects: params.excludeProjects,
      issueType: params.issueType,
      q: params.q,
      missingField: params.missingField,
      reporter: params.reporter,
      creator: params.creator,
      owner: params.owner,
    };
    // Deleted Issues default to "most recently detected first" unless the user picked a column.
    const sort = params.sort ?? (onDeletedTab ? "deleted_at" : onCandidateTab ? "missing_since" : null);
    // Candidates: longest-missing first (the review queue); deleted: most recently marked first.
    const direction = params.sort ? params.direction : onDeletedTab ? "desc" : onCandidateTab ? "asc" : params.direction;
    const filtered = sortTrackerRows(applyTrackerFilters(pool, params, labels, excluded), sort, direction, labels, excluded);
    const rows = filtered.slice((page - 1) * pageSize, page * pageSize).map((row) => ({
      ...row,
      missing: getMissingFields(row, labels, excluded),
      missing_description: missingDescriptionFieldsFor(row),
    }));
    const people = extractTrackerPeopleOptions(pool);
    const now = new Date();

    return NextResponse.json(
      {
        success: true,
        rows,
        total: filtered.length,
        page,
        page_size: pageSize,
        tab_counts: trackerTabCounts(all, base, labels, excluded, deletedAll, candidates),
        project_counts: trackerProjectCounts(pool, base, labels, excluded, onDeletedTab ? "deleted" : onCandidateTab ? "potentially_deleted" : "missing_fields"),
        filter_options: {
          projects: [...new Set(pool.map((r) => r.project))].sort(),
          years: trackerYears(minYear, currentYear),
          missing_fields: TRACKER_MISSING_FIELD_KEYS.filter((k) => !excluded.includes(k)).map((value) => ({
            value,
            label: TRACKER_MISSING_FIELD_LABELS[value],
          })),
          ...people,
        },
        excluded_fields: excluded,
        can_edit_field_settings: user.role === "admin" || user.role === "manager",
        can_manage_deletions: canManageDeletions,
        can_edit_rows: canManageDeletions, // administrators: Edit and Delete on every row
        description_synced: TRACKER_DESCRIPTION_SYNCED,
        jira_browse_base: cfg.jiraUrl ? `${cfg.jiraUrl.replace(/\/+$/, "")}/browse` : "",
        meta: { last_updated: now.toISOString(), last_updated_label: freshnessLabel(now) },
      },
      { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesTeam) } }
    );
  } catch (error) {
    console.error("QA tracker failed:", error);
    return NextResponse.json({ success: false, message: "Failed to load tracker data." }, { status: 500 });
  }
}
