import { NextRequest } from "next/server";
import { can, deliveryEnabled } from "@/lib/delivery/access";
import { deliveryGate, json } from "@/lib/delivery/gate";
import { filtersFrom } from "@/lib/delivery/prflow/params";
import { loadOverview } from "@/lib/delivery/overview/load";

export const dynamic = "force-dynamic";

/**
 * Delivery Overview: a compact headline set composed from DORA, PR flow and CI, source coverage and a setup checklist, over the repositories
 * the viewer may see. ?from&to (YYYY-MM-DD, max 366 days), ?repository=<id>, ?squad=<name>. A failing section is returned as {status:"error"}.
 */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("metrics", "delivery.view");
  if (!g.ok) return g.response;
  const f = filtersFrom(req.nextUrl.searchParams);
  if ("status" in f) return f;
  try {
    const r = await loadOverview(g.scope, f, { ingestionEnabled: await deliveryEnabled("ingestion") });
    if (r.notFound) return json({ message: "Repository or squad not found." }, 404);
    const { options, ...rest } = r.overview;
    return json({
      period: { from: f.range.from.toISOString(), to: f.range.to.toISOString() },
      filters: { repository: f.repositoryId, squad: f.squad },
      options, restricted: g.scope.restricted,
      capabilities: { configure: can(g.user, "delivery.configure") },
      ...rest,
    });
  } catch (e) {
    console.error("load delivery overview failed:", e);
    return json({ message: "Could not load the delivery overview." }, 500);
  }
}
