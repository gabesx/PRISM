import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { todayStr } from "@/lib/performance/dates";
import { loadEpicDateFieldsByKeys, loadIssuesCached } from "@/lib/performance/issues";
import { privateCacheControl } from "@/lib/performance/cache";
import { getAllSettings } from "@/lib/settings";
import {
  buildQaRituals,
  issueProjectKeys,
  ritualMatchesFromSettings,
  ritualParentEpicKeys,
  squadLabel,
  toWireEpics,
  type QaRitualsLock,
} from "@/lib/performance/qaRituals";

export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const startDate = range.startDate;
  const resolvedEnd = range.endDate ?? todayStr();
  const refresh = q.get("refresh") === "true";
  const squadRaw = (q.get("squad") ?? "").trim();
  const projectRaw = (q.get("project") ?? "").trim();
  const lock: QaRitualsLock = {
    squad: squadRaw && squadRaw !== "all" ? squadRaw : null,
    project: projectRaw && projectRaw !== "all" ? projectRaw : null,
  };

  try {
    const { cfg, jiraUsers, visibleIds, roster } = await loadActorContext(user);
    const visibleUsers =
      visibleIds === null ? jiraUsers : jiraUsers.filter((u) => visibleIds.includes(u.id));
    const visibleIdSet = visibleIds === null ? null : new Set(visibleUsers.map((u) => u.id));
    const squadByUserId = new Map<number, string | null>(jiraUsers.map((u) => [u.id, u.squad]));
    const roleByUserId = new Map<number, string | null>(
      jiraUsers.map((u) => [u.id, u.role])
    );
    const settings = await getAllSettings();
    const matches = ritualMatchesFromSettings(settings);

    const { value: issueSet, version } = await loadIssuesCached(
      cfg,
      startDate,
      range.endDate,
      refresh
    );
    const issues = issueSet.issues;
    const epicDateFields = await loadEpicDateFieldsByKeys(ritualParentEpicKeys(issues));

    const epics = buildQaRituals({
      issues,
      epicDateFields,
      cfg,
      matches,
      rangeStart: startDate,
      rangeEnd: resolvedEnd,
      lock,
      squadByUserId,
      visibleIdSet,
      divisionOf: roster.divisionOf,
      roleByUserId,
    });

    const filterSquads = [...new Set(visibleUsers.map((u) => squadLabel(u.squad)))].sort();

    const res = NextResponse.json({
      success: true,
      period: { start_date: startDate, end_date: resolvedEnd },
      lock,
      jira_browse_base: cfg.jiraUrl || null,
      projects: issueProjectKeys(issues),
      filter_options: { squads: filterSquads },
      epics: toWireEpics(epics),
    });
    res.headers.set("Cache-Control", privateCacheControl(cfg.cacheMinutesTeam));
    res.headers.set("X-Cache-Version", String(version));
    return res;
  } catch (error) {
    console.error("[qa/rituals]", error);
    return NextResponse.json({ success: false, message: "Failed to load rituals." }, { status: 500 });
  }
}
