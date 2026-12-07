import { json, qualityGate, readBody } from "@/lib/quality/gate";
import { qualityScope } from "@/lib/quality/scope";
import { filtersFrom } from "@/lib/quality/testcoverage/params";
import { saveCoverageSnapshots, SnapshotError } from "@/lib/quality/testcoverage/snapshots";

export const dynamic = "force-dynamic";

/**
 * Save an immutable coverage snapshot (needs quality.snapshot; unrestricted viewers only, 403 otherwise). Insert-only: the same inputs return the existing
 * rows with created=false. Body: { project?, squad?, release?, from?, to?, basis? }; exactly one of project, squad or release identifies the scope.
 */
export async function POST(req: Request) {
  const g = await qualityGate("metrics", "quality.snapshot");
  if (!g.ok) return g.response;
  if (g.scope.restricted) return json({ message: "Snapshots can be saved by viewers with unrestricted visibility only." }, 403);
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request body." }, 422);
  const params = new URLSearchParams();
  for (const k of ["project", "squad", "release", "from", "to", "basis"]) {
    const v = body[k];
    if (typeof v === "string" || typeof v === "number") params.set(k, String(v));
    else if (v !== undefined && v !== null) return json({ message: `${k} must be text.` }, 422);
  }
  const now = new Date();
  const f = filtersFrom(params, now);
  if ("status" in f) return f;
  try {
    const scope = await qualityScope(g.user, { project: f.project, squad: f.squad });
    const result = await saveCoverageSnapshots(g.user, scope, f, now);
    return json(result, result.saved.some((s) => s.created) ? 201 : 200);
  } catch (e) {
    if (e instanceof SnapshotError) return json({ message: e.message }, e.status);
    console.error("save coverage snapshot failed:", e);
    return json({ message: "Could not save the snapshot." }, 500);
  }
}
