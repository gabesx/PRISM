import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission, resolveApiRole } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import {
  quarterStartFor,
  todayStr,
  workingDays,
} from "@/lib/performance/dates";
import {
  classifyStatus,
  effectiveSP,
  loadIssuesCached,
  } from "@/lib/performance/issues";
import { visibilityLabel } from "@/lib/performance/visibility";
import { loadLeaveDatesByUserId, loadLeaveDaysInRange } from "@/lib/performance/leave";
import { loadScheduleLinks } from "@/lib/performance/issueLinks";
import { buildTeamRows, isWipExcludedType } from "@/lib/performance/team";
import { CACHE_STORE_NAME, cached, privateCacheControl } from "@/lib/performance/cache";
import {
  buildMatrix,
  buildWipMatrix,
  filterCells,
  personTouchesLock,
  type WipCell,
  type WorkloadLock,
  type WorkloadPerson,
} from "@/lib/performance/workload";
import { buildSchedule, leaveBarsForGantt, toLeanScheduleIssue, weekdayHolidaysOnTrack } from "@/lib/performance/workloadSchedule";

// Live-JQL mode queries Jira for the whole period on cache misses.
export const maxDuration = 120;

const UNASSIGNED = "Unassigned";
const label = (raw: string | null | undefined): string => (raw ?? "").trim() || UNASSIGNED;

// Person + the project keys they touched — the extra field drives the AND lock
// (personTouchesLock) and is stripped before the person reaches the client.
type PersonWithProjects = WorkloadPerson & { issueProjects: string[] };

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !canViewEngineeringSections(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const isAdmin = user.role === "admin";

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;

  // Lock params — comma-separated for multi-select; "all"/omitted/empty means
  // no lock on that axis (§AND locks, OR within an axis).
  const parseLockValues = (raw: string | null): string[] | null => {
    const values = (raw ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter((v) => v && v !== "all");
    return values.length > 0 ? values : null;
  };
  const lock: WorkloadLock = {
    squad: parseLockValues(q.get("squad")),
    project: parseLockValues(q.get("project")),
  };
  const refresh = q.get("refresh") === "true";

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);
    const visibleUsers =
      visibleIds === null ? jiraUsers : jiraUsers.filter((u) => visibleIds.includes(u.id));
    const visibleIdSet = new Set(visibleUsers.map((u) => u.id));
    const squadByUserId = new Map<number, string | null>(visibleUsers.map((u) => [u.id, u.squad]));

    // Unfiltered matrix inputs + people are cached (no visibility scope in the
    // key — a person's own rows never change with who's viewing, only which
    // of them a given actor may see, so up to 30 differently-scoped actors
    // now share one build instead of rebuilding it per scope, mirroring the
    // team route's fix). Squad/project locks and the visibility scope both
    // apply *after* the cache read. The `_v2` namespace guards against
    // reading a pre-`completedMatrix` build shape from a cache entry that
    // outlived a deploy. `_v3` guarded the raw-`matrixIssues` shape change.
    // `_v4` guarded the deploy that added role/level/tribe/githubLogin.
    // `_v5` guarded the deploy that added `totalSp` on `peopleFull`.
    // `_v6` invalidates people built without per-person leave-adjusted expected SP.
    // `_v7` invalidates builds without `scheduleIssues`.
    // `_v8` invalidates builds without `scheduleLinks`/`leaveDays` — the two
    // DB reads that used to run on every request, lock change included. They
    // are scope-free like the rest of the build and narrowed post-cache.
    const logicalKey = `performance:workload_v8:${startDate}:${endDate ?? ""}`;

    const { value: build, version } = await cached(
      logicalKey,
      cfg.cacheMinutesTeam,
      refresh,
      async () => {
        const { issues, mode, latestCreatedDate } = (await loadIssuesCached(cfg, startDate, endDate, refresh)).value;
        const throughput = issues.filter((i) => !i.excluded);
        // Classify once per issue and share it — also lets a WIP-excluded
        // issue type (e.g. a Story left "In Progress" as a container) drop
        // out of the in-progress bucket everywhere, without touching how any
        // other workflow (done/backlog) is classified.
        const classified = throughput.map((i) => ({ issue: i, workflow: classifyStatus(i, cfg) }));
        const inWipScope = ({ issue, workflow }: (typeof classified)[number]) =>
          !(workflow === "in_progress" && isWipExcludedType(issue, cfg));

        const scheduleIssues = classified
          .filter(inWipScope)
          .map(({ issue, workflow }) => toLeanScheduleIssue(issue, workflow, effectiveSP(issue)))
          .filter((x): x is NonNullable<typeof x> => x != null);

        // Every assignee, not just this actor's visible set — the visibility
        // scope only decides which of these rows a given actor may see, so
        // it's applied after the cache read instead of narrowing the build.
        const matrixIssues = classified
          .filter(({ issue }) => issue.assigneeId != null)
          .filter(inWipScope)
          .map(({ issue, workflow }) => ({
            assigneeId: issue.assigneeId,
            projectKey: issue.projectKey,
            workflow,
            points: effectiveSP(issue),
          }));

        // Distinct project keys per assignee — "touched at least one issue"
        // membership for the project lock (not just the primary project).
        const projectsByUser = new Map<number, Set<string>>();
        for (const i of throughput) {
          if (i.assigneeId == null) continue;
          let set = projectsByUser.get(i.assigneeId);
          if (!set) {
            set = new Set<string>();
            projectsByUser.set(i.assigneeId, set);
          }
          set.add(label(i.projectKey));
        }

        const userIds = jiraUsers.map((u) => u.id);
        const [leaveDatesByUserId, leaveDays, scheduleLinks] = await Promise.all([
          loadLeaveDatesByUserId(userIds),
          loadLeaveDaysInRange(userIds, startDate, endDate ?? todayStr()),
          loadScheduleLinks(scheduleIssues.map((i) => i.issueKey)),
        ]);
        const rows = buildTeamRows({
          cfg,
          allIssues: issues,
          jiraUsers,
          startDate,
          endDate,
          leaveDatesByUserId,
          divisionOf: roster.divisionOf,
        });
        const peopleFull: PersonWithProjects[] = rows.map((r) => ({
          userId: r.user_id,
          name: r.name,
          role: r.role,
          level: r.level,
          tribe: r.tribe,
          githubLogin: roster.githubLoginOf.get(r.user_id) ?? null,
          squad: label(r.squad),
          primaryProject: r.primary_project_key,
          utilizationStatus: r.utilization_status,
          utilizationRatio: r.utilization_ratio,
          expectedPoints: r.expected_points,
          completedPoint: r.completed_point,
          wipIssues: r.in_progress_task,
          wipSp: r.in_progress_point,
          totalSp: r.total_point,
          issueProjects: [...(projectsByUser.get(r.user_id) ?? [])],
        }));

        return {
          matrixIssues,
          scheduleIssues,
          scheduleLinks,
          leaveDays,
          peopleFull,
          mode,
          latestCreatedDate,
          issuesInPeriod: issues.length,
        };
      }
    );

    const resolvedEnd = endDate ?? todayStr();
    const wd = workingDays(startDate, resolvedEnd, cfg);

    const scopedScheduleIssues =
      visibleIds === null
        ? build.scheduleIssues
        : build.scheduleIssues.filter((i) => visibleIdSet.has(i.assigneeId));
    const schedule = buildSchedule({
      issues: scopedScheduleIssues,
      namesByUserId: new Map(visibleUsers.map((u) => [u.id, u.name])),
      squadByUserId,
      lock,
      rangeStart: startDate,
      rangeEnd: resolvedEnd,
      jiraBrowseBase: cfg.jiraUrl || null,
    });
    const holidaySource = cfg.useIndonesianHolidays ? cfg.indonesianHolidays : [];
    schedule.holidays = weekdayHolidaysOnTrack(holidaySource, schedule.weeks);
    const scopedLeaveDays =
      visibleIds === null
        ? build.leaveDays
        : build.leaveDays.filter((d) => visibleIdSet.has(d.jiraUserId));
    schedule.leave = leaveBarsForGantt(scopedLeaveDays, startDate, resolvedEnd);
    // Keep every edge touching a scoped issue. Bare counterpart issue keys may
    // belong to issues outside the actor's visibility scope (e.g. a different
    // squad) — same order of exposure as parentKey/parentSummary already
    // crossing scope via epic grouping.
    const scopedKeys = new Set(scopedScheduleIssues.map((i) => i.issueKey));
    schedule.links =
      visibleIds === null
        ? build.scheduleLinks
        : build.scheduleLinks.filter((l) => scopedKeys.has(l.from) || scopedKeys.has(l.to));

    // --- Apply the visibility scope (post-cache) ---
    const scopedMatrixIssues =
      visibleIds === null
        ? build.matrixIssues
        : build.matrixIssues.filter((i) => i.assigneeId != null && visibleIdSet.has(i.assigneeId));
    const matrix = buildWipMatrix(scopedMatrixIssues, squadByUserId);
    // Issue-exact completed SP by squad × project (done classification), so
    // the project chart splits completed work by real project key rather
    // than approximating with each person's primary project.
    const completedMatrix = buildMatrix(scopedMatrixIssues, squadByUserId, "done");
    const peopleFull =
      visibleIds === null
        ? build.peopleFull
        : build.peopleFull.filter((p) => visibleIds.includes(p.userId));
    const filterSquads = [...new Set(peopleFull.map((p) => p.squad))].sort();
    const filterProjects = [...new Set(peopleFull.flatMap((p) => p.issueProjects))].sort();

    // --- Apply the AND lock (post-scope) ---
    const lockedCells = filterCells(matrix.cells, lock);
    const visibleSquads = (lock.squad ?? matrix.squads).slice();
    const visibleProjects = (lock.project ?? matrix.projects).slice();
    // Zero-fill the cartesian product so a locked empty cell is still visible.
    const cellByKey = new Map(lockedCells.map((c) => [`${c.squad} ${c.project}`, c]));
    const cells: WipCell[] = [];
    for (const squad of visibleSquads) {
      for (const project of visibleProjects) {
        cells.push(
          cellByKey.get(`${squad} ${project}`) ?? { squad, project, points: 0, issueCount: 0 }
        );
      }
    }

    const lockedPeople = peopleFull.filter((p) =>
      personTouchesLock(p.squad, p.issueProjects, lock)
    );

    const wipSp = Math.round(lockedCells.reduce((s, c) => s + c.points, 0) * 100) / 100;
    const wipIssues = lockedCells.reduce((s, c) => s + c.issueCount, 0);
    const over = lockedPeople.filter((p) => p.utilizationStatus === "OVER_UTILIZED").length;
    const under = lockedPeople.filter((p) => p.utilizationStatus === "UNDER_UTILIZED").length;
    const onTrack = lockedPeople.filter((p) => p.utilizationStatus === "AS_EXPECTED").length;
    const ratios = lockedPeople
      .map((p) => p.utilizationRatio)
      .filter((r): r is number => r != null);
    const avgUtil = ratios.length
      ? Math.round((ratios.reduce((s, r) => s + r, 0) / ratios.length) * 100)
      : null;

    // Chart series (lock-applied). Squad cut: expected/completed per person,
    // WIP from the in-progress matrix. Project cut: WIP and completed both
    // issue-exact from the two matrices (assignee squad × issue project key).
    const lockedCompletedCells = filterCells(completedMatrix.cells, lock);
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const sumCells = (list: WipCell[]) => r2(list.reduce((s, c) => s + c.points, 0));

    const by_squad = [...new Set(lockedPeople.map((p) => p.squad))].sort().map((squad) => {
      const inSquad = lockedPeople.filter((p) => p.squad === squad);
      return {
        squad,
        expected: r2(inSquad.reduce((s, p) => s + p.expectedPoints, 0)),
        completed: r2(inSquad.reduce((s, p) => s + p.completedPoint, 0)),
        wip: sumCells(lockedCells.filter((c) => c.squad === squad)),
      };
    });

    const by_project = [...new Set([...lockedCells, ...lockedCompletedCells].map((c) => c.project))]
      .sort()
      .map((project) => ({
        project,
        completed: sumCells(lockedCompletedCells.filter((c) => c.project === project)),
        wip: sumCells(lockedCells.filter((c) => c.project === project)),
      }));

    // §2.3 — utilization and level are admin-only. Drop the internal
    // issueProjects field and strip per-person utilization/level for non-admins.
    const people: WorkloadPerson[] = lockedPeople.map(({ issueProjects, ...rest }) => {
      void issueProjects;
      return isAdmin
        ? rest
        : { ...rest, utilizationStatus: null, utilizationRatio: null, level: null };
    });

    // §3.6-style empty-state meta.
    let emptyReason: string | null = null;
    if (peopleFull.length === 0) {
      const latest = build.latestCreatedDate;
      if (latest && latest < startDate) emptyReason = "stale_local_data";
      else if (jiraUsers.length === 0) emptyReason = "no_jira_users";
      else if (visibleIds !== null && visibleIds.length === 0) emptyReason = "scope_empty";
      else if (visibleIds !== null && visibleUsers.length === 0) emptyReason = "scope_no_match";
      else if (build.issuesInPeriod === 0) emptyReason = "no_issues_in_period";
      else emptyReason = "no_activity";
    }

    return NextResponse.json({
      success: true,
      role: resolveApiRole(user),
      show_admin_columns: isAdmin,
      period: {
        start_date: startDate,
        end_date: resolvedEnd,
        working_days: wd,
        data_coverage: {
          mode: build.mode,
          latest_created_date: build.latestCreatedDate,
          suggested_start_date: build.latestCreatedDate
            ? quarterStartFor(build.latestCreatedDate)
            : null,
        },
      },
      lock,
      stats: {
        people_over: isAdmin ? over : null,
        people_under: isAdmin ? under : null,
        people_on_track: isAdmin ? onTrack : null,
        avg_utilization_pct: isAdmin ? avgUtil : null,
        wip_sp: wipSp,
        wip_issues: wipIssues,
      },
      matrix: { squads: visibleSquads, projects: visibleProjects, cells },
      schedule,
      charts: { by_squad, by_project },
      people,
      filter_options: { squads: filterSquads, projects: filterProjects },
      meta: { empty_reason: emptyReason },
      visibility: visibilityLabel(user),
      cache: { store: CACHE_STORE_NAME, version },
      timestamp: new Date().toISOString(),
    }, { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesTeam) } });
  } catch (error) {
    console.error("Performance workload failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to load workload data. Please try again." },
      { status: 500 }
    );
  }
}
