import { NextRequest } from "next/server";
import { failure } from "@/lib/capacity/gate";
import { json, pageFrom, qualityGate, readBody } from "@/lib/quality/gate";
import { loadVisibleRelease } from "@/lib/quality/release/load";
import { listReadinessSnapshots, saveReadinessSnapshot, SnapshotError } from "@/lib/quality/release/snapshots";

export const dynamic = "force-dynamic";

const releaseId = (v: unknown): number | null => (typeof v === "number" ? (Number.isInteger(v) && v > 0 && v < 1_000_000_000 ? v : null) : typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : null);

/** Saved readiness snapshots of one release, exactly as stored (never recomputed). Unrestricted viewers only. */
export async function GET(req: NextRequest) {
  const g = await qualityGate("release", "quality.view");
  if (!g.ok) return g.response;
  const id = releaseId(req.nextUrl.searchParams.get("release"));
  if (id === null) return json({ message: "release must be a release id." }, 422);
  const page = pageFrom(req.nextUrl.searchParams);
  if ("status" in page) return page;
  try {
    if (!(await loadVisibleRelease(g.scope, id))) return json({ message: "Release not found." }, 404);
    return json(await listReadinessSnapshots(g.user, g.scope, id, page.page, page.pageSize));
  } catch (e) {
    return e instanceof SnapshotError ? json({ message: e.message }, e.status) : failure(e, "list readiness snapshots");
  }
}

/**
 * body { release }. Stores the full assessed readiness of the release as an append-only row, so a published picture never changes. The same inputs
 * store nothing new (created: false). quality.snapshot and an unrestricted viewer only.
 */
export async function POST(req: NextRequest) {
  const g = await qualityGate("release", "quality.snapshot");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  const id = releaseId(b?.release);
  if (id === null) return json({ message: "release must be a release id." }, 422);
  try {
    const r = await saveReadinessSnapshot(g.user, g.scope, id, new Date());
    return json({ ...r }, r.created ? 201 : 200);
  } catch (e) {
    return e instanceof SnapshotError ? json({ message: e.message }, e.status) : failure(e, "save the readiness snapshot");
  }
}
