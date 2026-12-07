import { NextRequest } from "next/server";
import { deliveryGate, json } from "@/lib/delivery/gate";
import { DoraFilterError, loadDora, withVisibleAuthors } from "@/lib/delivery/dora/load";
import { parseDoraQuery, parsePage } from "@/lib/delivery/dora/query";

export const dynamic = "force-dynamic";
const KINDS = ["deployments", "changes", "failures", "candidates"] as const;

/** Paginated source evidence behind the DORA figures. Needs delivery.view_evidence; the total is counted after visibility and filters. */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("metrics", "delivery.view_evidence");
  if (!g.ok) return g.response;
  const sp = req.nextUrl.searchParams;
  const kind = sp.get("kind") as (typeof KINDS)[number] | null;
  if (!kind || !KINDS.includes(kind)) return json({ message: "kind must be deployments, changes, failures or candidates." }, 422);
  const q = parseDoraQuery(sp);
  if ("status" in q) return q;
  const pg = parsePage(sp);
  if ("status" in pg) return pg;
  try {
    const { analysis } = await loadDora(g.scope, q);
    const all = analysis.rows[kind] as unknown[];
    const slice = all.slice((pg.page - 1) * pg.pageSize, pg.page * pg.pageSize);
    const rows = kind === "changes" ? withVisibleAuthors(g.scope, slice as { author: string | null }[]) : slice;
    return json({ kind, page: pg.page, pageSize: pg.pageSize, total: all.length, truncated: analysis.truncated, rows });
  } catch (e) {
    if (e instanceof DoraFilterError) return json({ message: e.message }, 404);
    console.error("dora drilldown failed", e);
    return json({ message: "Could not load the evidence." }, 500);
  }
}
