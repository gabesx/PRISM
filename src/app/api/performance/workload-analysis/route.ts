import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewLeaderboard } from "@/lib/nav";
import { loadActorContext, type ActorContext } from "@/lib/performance/actor";
import { selfJiraUserIds } from "@/lib/performance/visibility";
import { CUTI_BERSAMA, todayStr } from "@/lib/performance/dates";
import { classifyStatus } from "@/lib/performance/issueHelpers";
import { loadPersonIssuesCached } from "@/lib/performance/issues";
import { withHistoryInProgress } from "@/lib/performance/inProgressHistory";
import { loadLeaveDaysInRange } from "@/lib/performance/leave";
import { isWeekendYmd } from "@/lib/performance/leaveAvailability";
import type { CalendarStatus } from "@/lib/performance/calendarStore";
import { ACK_ROLES, acksForYear, canAckAs, isEmployedInYear, projectRowsForPerson, yearRange, type AckRole, type Acks, type LeaveSummary, type Profile, type ProjectEntries, type SectionRows } from "@/lib/performance/workloadAnalysis";
import { accountsOf, aliasToPrimary, mergeIssueSets, remapAssignees, remapLeave, resolvePrimary, withoutAliases } from "@/lib/performance/personMerges";
import { formVersion, loadEmploymentWindows, loadMerges, loadPersonSnapshot, loadTemplate, resolveVisiblePerson } from "@/lib/performance/workloadAnalysisStore";

export const maxDuration = 120;

const NOT_FOUND = { success: false, message: "No such person." };

/**
 * People the viewer may open (the same visibility scope as the other
 * performance pages) and, for a chosen person, their PROJECT BASIC rows.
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
  const refresh = q.get("refresh") === "true";
  const includeNotEmployed = q.get("include_not_employed") === "true";

  try {
    const { cfg, jiraUsers, visibleIds } = await loadActorContext(user);
    // People merged into one are listed once (the primary); their accounts' issues and leave are added to the primary's below.
    const merges = await loadMerges();
    const aliasMap = aliasToPrimary(merges);
    const visible = withoutAliases(visibleIds === null ? jiraUsers : jiraUsers.filter((u) => visibleIds.includes(u.id)), aliasMap);
    // Only people who were employed for some part of the year (First Join .. Resign Date, saved on their form) are listed, so
    // someone who resigned in 2026 is not offered for 2027, and someone who joins later is not offered before. Nobody with
    // no dates saved is left out. `include_not_employed` lists everyone, to open a form and set the dates (e.g. a rejoin).
    const windows = await loadEmploymentWindows(visible.map((u) => u.id));
    const employed = (id: number) => isEmployedInYear(windows.get(id) ?? { firstJoin: "", resignDate: "" }, year);
    const people = visible.filter((u) => includeNotEmployed || employed(u.id)).map((u) => ({ id: u.id, name: u.name }));
    const notEmployedHidden = includeNotEmployed ? 0 : visible.length - people.length;
    // Who the form opens on when no one is picked: the viewer's own identity if it is in the list, else the first person listed.
    const self = await selfJiraUserIds(user);
    const defaultPerson = (people.find((p) => self.includes(p.id)) ?? people[0])?.id ?? null;

    let project: ReturnType<typeof projectRowsForPerson> | null = null;
    let profile: Profile | null = null;
    let projectEntries: ProjectEntries = {};
    let sectionRows: SectionRows = {};
    let calendar: CalendarStatus | null = null;
    let acks: Acks = {};
    let ackAllowed: Record<AckRole, boolean> | null = null;
    let formVer: string | null = null;
    let unlinkedSignatories: AckRole[] = [];
    let canLinkSignatories = false;
    let template = null;
    let personId: number | null = null;
    let mergedAliases: { id: number; name: string }[] = [];
    let leave: LeaveSummary | null = null;
    const rawPerson = q.get("person");
    if (rawPerson) {
      // An account merged into someone opens on that person.
      const target = await resolveVisiblePerson(user, { cfg, jiraUsers, visibleIds } as ActorContext, resolvePrimary(Number(rawPerson), aliasMap));
      if (!target) return NextResponse.json(NOT_FOUND, { status: 404 });
      const { startDate, endDate } = yearRange(year, today);
      // Two things at once, and only two: this person's issues (not the whole
      // year's, which was ~6.5 MB), and their four small reads as one batch on a
      // single connection. Fanning every read out separately used up the pool and
      // starved a concurrent save (P2024).
      // A merged person has several accounts: each one's issues and leave are added to the person's.
      const accounts = accountsOf(target.id, merges);
      const accountUsers = accounts.map((id) => jiraUsers.find((u) => u.id === id)).filter((u) => u !== undefined);
      const [issueSets, snapshot, tpl, leaveRaw] = await Promise.all([
        Promise.all(accountUsers.map((u) => loadPersonIssuesCached(cfg, { id: u.id, accountId: u.jiraAccountId, name: u.name }, startDate, endDate, refresh))),
        loadPersonSnapshot(target.id, year),
        loadTemplate(),
        loadLeaveDaysInRange(accounts, `${year}-01-01`, `${year}-12-31`),
      ]);
      const leaveRows = remapLeave(leaveRaw, aliasMap);
      mergedAliases = accountUsers.filter((u) => u.id !== target.id).map((u) => ({ id: u.id, name: u.name }));
      personId = target.id;
      // Weekend rows (calendar imports) are not working days, so they count for nothing.
      const workdays = leaveRows.filter((l) => !isWeekendYmd(l.onDate));
      leave = { days: workdays.length, byReason: {}, dates: [...new Set(workdays.map((l) => l.onDate))].sort() };
      for (const l of workdays) leave.byReason[l.reason] = (leave.byReason[l.reason] ?? 0) + 1;
      // In Progress hours come from the stored status history (the issue's own column is almost empty).
      const personIssues = await withHistoryInProgress(remapAssignees(mergeIssueSets(issueSets.map((set) => set.value.issues)), aliasMap), new Set([target.id]), cfg);
      // "Done" is the app's own definition (PRD 6.5, the one throughput uses): Jira leaves the resolution date empty on most Done issues, so it cannot tell done from open.
      project = projectRowsForPerson(personIssues.map((i) => ({ ...i, isDone: classifyStatus(i, cfg) === "done" })), target.id);
      // Departemen defaults to the person's Jira role until someone types one.
      profile = { ...snapshot.profile, departemen: snapshot.profile.departemen || target.role?.trim() || "" };
      projectEntries = snapshot.projectEntries;
      sectionRows = snapshot.sectionRows;
      calendar = snapshot.calendar;
      acks = acksForYear(snapshot.acks, year);
      formVer = formVersion({ profile: snapshot.profile, entries: snapshot.projectEntries, rows: snapshot.sectionRows, signatoryUserIds: snapshot.signatoryUserIds });
      // Only the app user a box is linked to, or an admin, may tick it; the form greys out the rest.
      const viewer = { id: user.id, isAdmin: hasPermission(user, "manage_settings") };
      // A name typed before accounts were linked: only an admin can tick it, and an admin's save links it.
      unlinkedSignatories = ACK_ROLES.filter((r) => snapshot.profile[r] !== "" && snapshot.signatoryUserIds[r] === null);
      canLinkSignatories = viewer.isAdmin;
      ackAllowed = Object.fromEntries(ACK_ROLES.map((r) => [r, canAckAs(viewer, snapshot.signatoryUserIds[r])])) as Record<AckRole, boolean>;
      template = tpl;
    }

    return NextResponse.json({
      success: true,
      year,
      people,
      notEmployedHidden,
      defaultPerson,
      person: personId,
      mergedAliases,
      jiraBrowseBase: cfg.jiraUrl || null,
      project,
      projectEntries,
      sectionRows,
      profile,
      acks,
      ackAllowed,
      formVersion: formVer,
      unlinkedSignatories,
      canLinkSignatories,
      // The Capacity and effort panel is for admins and managers only (the same roles as the leaderboard).
      canViewCapacityEffort: canViewLeaderboard(user.role),
      calendar,
      leave,
      today,
      // Red-calendar public holidays only: cuti bersama stays a working day (people take leave on it).
      holidays: cfg.useIndonesianHolidays ? cfg.indonesianHolidays.filter((d) => !CUTI_BERSAMA.has(d)) : [],
      // The cuti bersama in the same editable list: the page can leave them out of working hours on request (separate from the red days).
      cutiBersama: cfg.useIndonesianHolidays ? cfg.indonesianHolidays.filter((d) => CUTI_BERSAMA.has(d)) : [],
      template: template ?? (await loadTemplate()),
    });
  } catch (error) {
    console.error("Workload analysis failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to load workload analysis. Please try again." },
      { status: 500 }
    );
  }
}
