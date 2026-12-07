import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewLeaderboard } from "@/lib/nav";
import { loadActorContext } from "@/lib/performance/actor";
import { CUTI_BERSAMA, todayStr } from "@/lib/performance/dates";
import { loadIssuesCached } from "@/lib/performance/issues";
import { classifyStatus } from "@/lib/performance/issueHelpers";
import { isInProgressStatus } from "@/lib/performance/jira";
import { withHistoryInProgress } from "@/lib/performance/inProgressHistory";
import { loadLeaveDaysInRange } from "@/lib/performance/leave";
import { isWeekendYmd } from "@/lib/performance/leaveAvailability";
import { emptyProfile, isEmployedInYear, yearRange } from "@/lib/performance/workloadAnalysis";
import { accountsOf, aliasToPrimary, remapAssignees, remapLeave, withoutAliases } from "@/lib/performance/personMerges";
import { loadMerges, loadOverviewData, loadTemplate } from "@/lib/performance/workloadAnalysisStore";
import { buildGroupForm } from "@/lib/performance/workloadProjects";
import { NO_TRIBE, type TribeCoverage } from "@/lib/performance/workloadTribes";

export const maxDuration = 120;

/**
 * A tribe's or squad's Analisa Beban Kerja for a year: the forms of everyone in it (within the
 * viewer's visibility scope) added together, shaped like a single person's form.
 * `tribe` and `squad` are optional; neither means everyone the viewer can see. `tribe=__no_tribe__` means the people with no tribe.
 * `engineer` (optional, comma-separated person ids) narrows that selection to those engineers; ids outside the viewer's visible selection are ignored,
 * so the filter can never reach data the viewer may not see. The whole form (summary, projects, members, trend inputs) is then theirs alone.
 * Everything counted here (tribes, member counts, coverage) comes from the people the viewer may see, never from the whole organisation.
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
  const tribe = q.get("tribe")?.trim() || "";
  const squad = q.get("squad")?.trim() || "";
  const personIds = new Set(
    (q.get("engineer") ?? "")
      .split(",")
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 200)
  );
  const basis = q.get("basis") === "year" ? "year" : "running";
  const workBasis = q.get("work_basis") === "excluded" ? "excluded" : "included";
  const refresh = q.get("refresh") === "true";

  try {
    const { cfg, jiraUsers, visibleIds } = await loadActorContext(user);
    // People merged into one are one member (the primary); their accounts' issues and leave count towards it.
    const merges = await loadMerges();
    const aliasMap = aliasToPrimary(merges);
    const visible = withoutAliases(visibleIds === null ? jiraUsers : jiraUsers.filter((u) => visibleIds.includes(u.id)), aliasMap);

    // The tribe -> squad choices come from everyone visible, not just the current selection.
    const squadsByTribe = new Map<string, Set<string>>();
    for (const u of visible) {
      if (!u.tribe) continue;
      const set = squadsByTribe.get(u.tribe) ?? squadsByTribe.set(u.tribe, new Set()).get(u.tribe)!;
      if (u.squad) set.add(u.squad);
    }
    const tribes = [...squadsByTribe.entries()]
      .map(([name, squads]) => ({ name, squads: [...squads].sort((a, b) => a.localeCompare(b)), members: visible.filter((u) => u.tribe === name).length }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const withoutTribe = visible.filter((u) => !u.tribe).length;

    const scoped =
      tribe === NO_TRIBE
        ? visible.filter((u) => !u.tribe)
        : visible.filter((u) => (!tribe || u.tribe === tribe) && (!squad || u.squad === squad));
    const { startDate, endDate } = yearRange(year, today);
    // The engineer filter narrows the tribe / squad selection after the profiles are known, so the choices on offer (`roster`) stay the whole
    // selection, whoever is picked. Profiles and leave are read once for the selection, as before; nothing is read for people outside it.
    const [issueSet, data, template, leave] = await Promise.all([
      loadIssuesCached(cfg, startDate, endDate, refresh),
      loadOverviewData(scoped.map((u) => u.id), year),
      loadTemplate(),
      loadLeaveDaysInRange(scoped.flatMap((u) => accountsOf(u.id, merges)), `${year}-01-01`, `${year}-12-31`),
    ]);
    const employed = scoped.filter((u) => isEmployedInYear(data.profiles.get(u.id)?.profile ?? emptyProfile(), year));
    const roster = employed.map((u) => ({ id: u.id, name: u.name, tribe: u.tribe ?? "", squad: u.squad ?? "" })).sort((a, b) => a.name.localeCompare(b.name));
    const chosen = personIds.size > 0 ? scoped.filter((u) => personIds.has(u.id)) : scoped;
    // Weekday leave only (calendar imports also write weekend rows), grouped by person.
    const leaveDatesByPerson = new Map<number, string[]>();
    for (const l of remapLeave(leave, aliasMap).filter((x) => !isWeekendYmd(x.onDate))) leaveDatesByPerson.set(l.jiraUserId, [...(leaveDatesByPerson.get(l.jiraUserId) ?? []), l.onDate]);
    // "In progress now" uses the rule behind the In Progress hours (a status that is In Progress by name), so the count and the hours always
    // agree on what In Progress means. The wider PRD 6.5 category (classifyStatus) also takes "Waiting for deployment", "Code review", etc.
    const tagged = remapAssignees(issueSet.value.issues, aliasMap).map((i) => (classifyStatus(i, cfg) !== "done" && isInProgressStatus(i.statusName, cfg) ? { ...i, isInProgressNow: true } : i));
    const groupIssues = await withHistoryInProgress(tagged, new Set(chosen.map((u) => u.id)), cfg);
    const coverage: TribeCoverage = {
      visiblePeople: visible.length,
      withTribe: visible.length - withoutTribe,
      withoutTribe,
      restricted: visibleIds !== null,
      selectedPeople: chosen.length,
      selectedWithoutProfile: chosen.filter((u) => !data.profiles.get(u.id)).length,
      selectedWithoutIssues: 0, // filled in below, from the form's members
    };
    const form = buildGroupForm({
      members: chosen.map((u) => ({ id: u.id, name: u.name, tribe: u.tribe ?? "", squad: u.squad ?? "" })),
      profiles: new Map(chosen.map((u) => [u.id, data.profiles.get(u.id)?.profile ?? emptyProfile()])),
      entriesByPerson: data.entries,
      issues: groupIssues,
      template,
      year,
      today,
      // Red-calendar public holidays only: cuti bersama stays a working day (people take leave on it).
      holidays: cfg.useIndonesianHolidays ? cfg.indonesianHolidays.filter((d) => !CUTI_BERSAMA.has(d)) : [],
      leaveDatesByPerson,
      basis,
      workBasis,
    });
    coverage.selectedWithoutIssues = form.members.filter((m) => m.issues === 0).length;
    // Workload Trend Analysis shows each engineer's own recorded workload month by month: admins and managers only, like Capacity and effort
    // (PR #245). Everyone else gets no trend inputs at all (no leave or join dates), not merely a hidden section.
    const canViewTrend = canViewLeaderboard(user.role);
    if (!canViewTrend) form.members = form.members.map((m) => ({ ...m, firstJoin: "", leaveDates: [] }));
    return NextResponse.json({
      success: true,
      year,
      /** Today (YYYY-MM-DD, the application's time zone): the trend's "not yet observed" and "month to date" are decided against this, not the browser's clock. */
      today,
      tribes,
      roster,
      canViewTrend,
      coverage,
      jiraBrowseBase: cfg.jiraUrl || null,
      template,
      // The working-hours choice skips these days, exactly as on the person form.
      holidays: cfg.useIndonesianHolidays ? cfg.indonesianHolidays.filter((d) => !CUTI_BERSAMA.has(d)) : [],
      cutiBersama: cfg.useIndonesianHolidays ? cfg.indonesianHolidays.filter((d) => CUTI_BERSAMA.has(d)) : [],
      ...form,
    });
  } catch (error) {
    console.error("Workload group form failed:", error instanceof Error ? error.name : "error");
    return NextResponse.json({ success: false, message: "Failed to load the squad form. Please try again." }, { status: 500 });
  }
}
