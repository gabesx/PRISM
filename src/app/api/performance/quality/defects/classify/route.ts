import { json, qualityGate, readBody } from "@/lib/quality/gate";
import { loadMappings } from "@/lib/quality/mappings";
import { ClassifyError, classifyDefect } from "@/lib/quality/defects/classify";

export const dynamic = "force-dynamic";

/** { defectKey, stage, productionImpact, releaseVersionId?, basis }: supersedes the defect's current classification (needs quality.classify). A defect the viewer cannot see is 404, exactly like a missing one. */
export async function POST(req: Request) {
  const g = await qualityGate("metrics", "quality.classify");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request body." }, 422);
  try {
    const classification = await classifyDefect({ user: g.user, scope: g.scope, mappings: await loadMappings() }, body);
    return json({ classification }, 201);
  } catch (e) {
    if (e instanceof ClassifyError) return json({ message: e.message }, e.status);
    if (typeof e === "object" && e && (e as { code?: string }).code === "P2002") return json({ message: "The defect was classified at the same time; try again." }, 409);
    console.error("classify defect failed:", e);
    return json({ message: "Could not save the classification." }, 500);
  }
}
