import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { loadActorContext } from "@/lib/performance/actor";
import { todayStr } from "@/lib/performance/dates";
import { loadIssuesCached } from "@/lib/performance/issues";
import { loadLeaveDaysInRange } from "@/lib/performance/leave";
import { isWeekendYmd } from "@/lib/performance/leaveAvailability";
import { acksForYear, emptyProfile, yearRange } from "@/lib/performance/workloadAnalysis";
import { accountsOf, aliasToPrimary, remapAssignees, remapLeave, withoutAliases } from "@/lib/performance/personMerges";
import { loadMerges, loadOverviewData, loadTemplate } from "@/lib/performance/workloadAnalysisStore";
import { buildOverviewRow, groupIssuesByAssignee } from "@/lib/performance/workloadOverview";

export const maxDuration = 120;

/**
 * Everyone the viewer may see, with their man-hours, man power and sign-off
 * state for a year — built from the same numbers each person's own form shows.
 * People not employed at all that year (First Join / Resign Date) are left out
 * unless asked for.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const q = req.nextUrl.searchParams;
  const today = todayStr();
  const year = Number(q.get("year") ?? today.slice(0, 4));
  if (!Number.isInteger(year) || year < 2000 || year > Number(today.slice(0, 4))) {
    return NextResponse.json({ success: false, message: "`year` must be a past or current year." }, { status: 422 });
  }
  const includeNotEmployed = q.get("include_not_employed") === "true";
  const refresh = q.get("refresh") === "true";
  const basis = q.get("basis") === "year" ? "year" : "running";

  try {
    const { cfg, jiraUsers, visibleIds } = await loadActorContext(user);
    // People merged into one are one row (the primary); their accounts' issues and leave count towards it.
    const merges = await loadMerges();
    const aliasMap = aliasToPrimary(merges);
    const people = withoutAliases(visibleIds === null ? jiraUsers : jiraUsers.filter((u) => visibleIds.includes(u.id)), aliasMap);
    const { startDate, endDate } = yearRange(year, today);

    // The issue set (shared with other pages), the saved forms (one batch), and the template.
    const [issueSet, data, template, leave] = await Promise.all([
      loadIssuesCached(cfg, startDate, endDate, refresh),
      loadOverviewData(people.map((p) => p.id), year),
      loadTemplate(),
      loadLeaveDaysInRange(people.flatMap((p) => accountsOf(p.id, merges)), `${year}-01-01`, `${year}-12-31`),
    ]);
    const leaveDays = new Map<number, number>();
    // Weekend rows (calendar imports) are not working days, so they take nothing off capacity.
    for (const l of remapLeave(leave, aliasMap).filter((x) => !isWeekendYmd(x.onDate))) leaveDays.set(l.jiraUserId, (leaveDays.get(l.jiraUserId) ?? 0) + 1);
    const byAssignee = groupIssuesByAssignee(remapAssignees(issueSet.value.issues, aliasMap));

    const all = people.map((p) => {
      const saved = data.profiles.get(p.id);
      return buildOverviewRow({
        person: { id: p.id, name: p.name, role: p.role },
        profile: saved?.profile ?? emptyProfile(),
        acks: saved ? acksForYear(saved.acks, year) : {},
        sectionRows: data.rows.get(p.id) ?? {},
        projectEntries: data.entries.get(p.id) ?? {},
        issues: byAssignee.get(p.id) ?? [],
        template,
        year,
        basis,
        today,
        leaveDays: leaveDays.get(p.id) ?? 0,
      });
    });
    const rows = (includeNotEmployed ? all : all.filter((r) => r.employed)).sort((a, b) => a.name.localeCompare(b.name));
    const round = (n: number) => Math.round(n * 100) / 100;
    return NextResponse.json({
      success: true,
      year,
      rows,
      totals: {
        people: rows.length,
        notEmployed: all.length - all.filter((r) => r.employed).length,
        manHours: round(rows.reduce((s, r) => s + r.totalManHours, 0)),
        manPower: round(rows.reduce((s, r) => s + r.manPower, 0)),
      },
    });
  } catch (error) {
    console.error("Workload overview failed:", error instanceof Error ? error.name : "error");
    return NextResponse.json({ success: false, message: "Failed to load the overview. Please try again." }, { status: 500 });
  }
}
