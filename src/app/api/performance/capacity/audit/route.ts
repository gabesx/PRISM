import { NextRequest } from "next/server";
import { gate, failure, json } from "@/lib/capacity/gate";
import { listPlanningAudit } from "@/lib/capacity/store";

export const dynamic = "force-dynamic";

/** Who changed which planning record, newest first. Only people the viewer may see; per-person rows need individual access. */
export async function GET(req: NextRequest) {
  const g = await gate("capacity", "capacity.view_squad");
  if (!g.ok) return g.response;
  try {
    const raw = req.nextUrl.searchParams.get("jiraUserId");
    const jiraUserId = raw && /^\d{1,9}$/.test(raw) ? Number(raw) : undefined;
    return json({ entries: await listPlanningAudit({ user: g.user, visibleIds: g.ctx.visibleIds }, { jiraUserId }) });
  } catch (e) {
    return failure(e, "load the change history");
  }
}
