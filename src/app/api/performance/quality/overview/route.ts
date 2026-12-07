import { NextRequest } from "next/server";
import { json, qualityGate, rangeFrom } from "@/lib/quality/gate";
import { loadOverview } from "@/lib/quality/overview/load";
import { filtersFrom } from "@/lib/quality/testcoverage/params";

export const dynamic = "force-dynamic";

/**
 * Quality Overview: headline figures composed from Test Coverage and Defect Intelligence, a data coverage/freshness strip and a setup checklist,
 * all for the viewer's scope. ?from&to (YYYY-MM-DD, required, at most 366 days) ?project=KEY ?squad=NAME ?release=<version id>.
 * Each part fails alone: it comes back as { status: "error", message } while the others still render.
 */
export async function GET(req: NextRequest) {
  const g = await qualityGate("metrics", "quality.view");
  if (!g.ok) return g.response;
  const q = new URLSearchParams(req.nextUrl.searchParams);
  const range = rangeFrom(q);
  if ("status" in range) return range;
  q.set("basis", "created");
  q.delete("asOf");
  const now = new Date();
  const f = filtersFrom(q, now);
  if ("status" in f) return f;
  try {
    const r = await loadOverview(g, f, now);
    if (r.notFound) return json({ message: "Not found." }, 404);
    return json({ ...r.overview });
  } catch (e) {
    console.error("load quality overview failed:", e);
    return json({ message: "Could not load the quality overview." }, 500);
  }
}
