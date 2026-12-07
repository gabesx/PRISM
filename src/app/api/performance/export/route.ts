import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import {
  ADMIN_ONLY_ROW_KEYS,
  TeamRow,
  loadTeamRowsCached,
  isAdminTeamSortKey,
  isTeamSortKey,
  sortRows,
} from "@/lib/performance/team";
import { csvAttachment, toCsv } from "@/lib/performance/csv";

export const maxDuration = 120;

const HEALTH = ["all", "attention", "red", "yellow", "green"];

// Stable column order for team CSV (admin-only keys omitted for non-admins).
export const TEAM_COLUMNS: (keyof TeamRow)[] = [
  "user_id",
  "display_id",
  "name",
  "role",
  "level",
  "tribe",
  "squad",
  "primary_project_key",
  "expected_points",
  "leave_days",
  "completion_rate",
  "kpi_state",
  "utilization_status",
  "utilization_ratio",
  "total_task",
  "total_point",
  "in_progress_task",
  "in_progress_point",
  "completed_task",
  "completed_point",
  "backlog_task",
  "backlog_point",
  "defect_count",
  "bug_count",
  "carry_over_rate",
  "avg_sprint",
  "velocity",
  "score",
  "estimation_classification",
];

// Phase 4 — team roster CSV. Same filters as GET /api/performance; all matching rows (no pagination).
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const isAdmin = user.role === "admin";

  const q = req.nextUrl.searchParams;
  const format = (q.get("format") ?? "csv").toLowerCase();
  if (format !== "csv") {
    return NextResponse.json(
      { success: false, message: "`format` must be csv." },
      { status: 422 }
    );
  }

  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);
    const search = (q.get("search") ?? "").slice(0, 255).trim().toLowerCase();
    const tribe = (q.get("tribe") ?? "").slice(0, 255).trim();
    const squad = (q.get("squad") ?? "").slice(0, 255).trim();
    let sort = q.get("sort") ?? "name";
    if (!isTeamSortKey(sort)) sort = "name";
    let sortDir: "asc" | "desc" = q.get("sort_dir") === "desc" ? "desc" : "asc";
    if (!isAdmin && isAdminTeamSortKey(sort)) {
      sort = "name";
      sortDir = "asc";
    }
    const healthRaw = q.get("health");
    const health = isAdmin && healthRaw && HEALTH.includes(healthRaw) ? healthRaw : null;
    const refresh = q.get("refresh") === "true";

    // search/tribe/squad narrow which users the build computes rows for, so
    // they stay part of the cache key. Visibility scope never changes any
    // row's own data — only which of the already-built rows this actor may
    // see — so it's applied after the cache read instead (§2.4 §5, same
    // shape as GET /api/performance).
    const candidates = jiraUsers.filter((u) => {
      if (tribe && u.tribe !== tribe) return false;
      if (squad && u.squad !== squad) return false;
      if (search) {
        const hay = [u.name, u.role, u.tribe, u.squad]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const { value: build } = await loadTeamRowsCached(cfg, {
      startDate,
      endDate,
      search,
      tribe,
      squad,
      candidates,
      divisionOf: roster.divisionOf,
      refresh,
    });

    const allRows =
      visibleIds === null ? build.rows : build.rows.filter((r) => visibleIds.includes(r.user_id));
    let filtered = allRows;
    if (health && health !== "all") {
      filtered =
        health === "attention"
          ? allRows.filter((r) => r.kpi_state !== "green")
          : allRows.filter((r) => r.kpi_state === health);
    }
    const sorted = sortRows(filtered, sort, sortDir);

    const headers = TEAM_COLUMNS.filter(
      (k) => isAdmin || !(ADMIN_ONLY_ROW_KEYS as string[]).includes(k)
    ) as string[];
    const rows = sorted.map((r) => {
      const copy: Record<string, unknown> = { ...r };
      if (!isAdmin) {
        for (const key of ADMIN_ONLY_ROW_KEYS) delete copy[key];
      }
      return copy;
    });

    const endLabel = endDate ?? "open";
    const filename = `performance-team_${startDate}_${endLabel}.csv`;
    return csvAttachment(filename, toCsv(headers, rows));
  } catch (error) {
    console.error("Performance team export failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to export performance data. Please try again." },
      { status: 500 }
    );
  }
}
