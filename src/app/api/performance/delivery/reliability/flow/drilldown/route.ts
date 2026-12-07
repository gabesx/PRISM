import { NextRequest } from "next/server";
import { failure } from "@/lib/capacity/gate";
import { deliveryGate, json, rangeFrom } from "@/lib/delivery/gate";
import { flowDrilldown } from "@/lib/delivery/flow/reliability";
import { pageParams, STAGES, STAGE_STATUSES, type StageName, type StageStatus } from "@/lib/delivery/flow/link";

export const dynamic = "force-dynamic";

/** Paginated evidence rows (one per pull request opened in the period) with every stage and its status. Needs delivery.view_evidence. */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("reliability", "delivery.view_evidence");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const range = rangeFrom(q);
  if ("status" in range) return range;
  const stage = q.get("stage"), status = q.get("status");
  if (stage && !(STAGES as readonly string[]).includes(stage)) return json({ message: "Unknown stage." }, 422);
  if (status && !(STAGE_STATUSES as readonly string[]).includes(status)) return json({ message: "Unknown status." }, 422);
  const repoId = Number(q.get("repositoryId"));
  try {
    const d = await flowDrilldown(g.scope, { ...range, repositoryId: Number.isInteger(repoId) && repoId > 0 ? repoId : null, stage: (stage as StageName) ?? undefined, status: (status as StageStatus) ?? undefined, ...pageParams(q) });
    return json(d);
  } catch (e) {
    return failure(e, "load the flow evidence");
  }
}
