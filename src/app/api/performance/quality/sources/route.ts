import { json, qualityGate } from "@/lib/quality/gate";
import { loadSources } from "@/lib/quality/sources/load";

export const dynamic = "force-dynamic";

/**
 * Mappings per kind, the names actually seen (unrestricted viewers only), mapping gaps, coverage with staleness, runs, the ingestion switch state
 * (read-only) and the capability matrix. Gate: qualityGate("metrics", "quality.view").
 */
export async function GET() {
  const g = await qualityGate("metrics", "quality.view");
  if (!g.ok) return g.response;
  try {
    return json({ ...(await loadSources(g.user, g.scope)) });
  } catch (e) {
    console.error("[quality-sources] load failed:", e instanceof Error ? e.message : "unknown error");
    return json({ message: "Could not load quality sources." }, 500);
  }
}
