import { NextRequest } from "next/server";
import { ALL_SQUADS } from "@/lib/capacity/allSquads";
import { gate, failure, json, squadFrom } from "@/lib/capacity/gate";
import { prisma } from "@/lib/db";
import { loadSprintList, scopeFor } from "@/lib/performance/sprintAnalytics/load";

export const dynamic = "force-dynamic";

/** Planning periods taken from Jira sprints (name and dates only), limited to sprints that contain an issue the viewer may see. */
export async function GET(req: NextRequest) {
  const g = await gate("capacity", "capacity.view_squad");
  if (!g.ok) return g.response;
  try {
    // "All squads" lists the sprints visible to the viewer with no squad filter.
    const raw = squadFrom(req.nextUrl.searchParams);
    const squad = raw === ALL_SQUADS ? null : raw;
    const scope = await scopeFor(g.user, { squad });
    const sprints = await loadSprintList(scope, { squad }, 40);
    const open = sprints.filter((s) => s.startAt && s.state !== "closed");
    // The planned end is not part of the shared sprint list (Phase 3 code, left as is), so read just that column for the sprints already allowed above.
    const planned = new Map((await prisma.jiraSprint.findMany({ where: { jiraSprintId: { in: open.map((s) => s.id) } }, select: { jiraSprintId: true, endAt: true } })).map((r) => [r.jiraSprintId, r.endAt]));
    const day = (d: Date | string) => (typeof d === "string" ? d : d.toISOString()).slice(0, 10);
    return json({ sprints: open.map((s) => ({ id: s.id, name: s.name, state: s.state, start: s.startAt!.slice(0, 10), end: day(s.completeAt ?? planned.get(s.id) ?? s.startAt!) })) });
  } catch (e) {
    return failure(e, "load planning periods");
  }
}
