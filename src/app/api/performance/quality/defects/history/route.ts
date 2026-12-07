import { NextRequest } from "next/server";
import { json, qualityGate } from "@/lib/quality/gate";
import { loadMappings } from "@/lib/quality/mappings";
import { classificationHistory } from "@/lib/quality/defects/classify";

export const dynamic = "force-dynamic";

/** Classification history of one defect (needs quality.view_evidence): ?defectKey=ABC-123. Hidden and missing defects are both 404. */
export async function GET(req: NextRequest) {
  const g = await qualityGate("metrics", "quality.view_evidence");
  if (!g.ok) return g.response;
  const key = (req.nextUrl.searchParams.get("defectKey") ?? "").trim();
  if (!key) return json({ message: "defectKey is required." }, 422);
  try {
    const history = await classificationHistory(g.scope, await loadMappings(), key);
    if (!history) return json({ message: "Defect not found." }, 404);
    return json({ defectKey: key, history });
  } catch (e) {
    console.error("load classification history failed:", e);
    return json({ message: "Could not load the classification history." }, 500);
  }
}
