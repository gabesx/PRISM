import { NextRequest } from "next/server";
import { failure } from "@/lib/capacity/gate";
import { json, qualityGate, readBody } from "@/lib/quality/gate";
import { RiskError, transitionQualityRisk, type RiskAction } from "@/lib/quality/rules/store";
import { buildReleasePayload } from "@/lib/quality/release/view";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Release Quality for one release: the extended readiness (six Phase 3 factors plus quality factors, each with its evidence class and whether it is
 * required), the release comparison and trends with their limitations, stored risks and the rule catalogue. Reading never evaluates rules and never
 * writes. A release the viewer can see none of is 404, exactly like one that does not exist. Advisory only: nothing here approves or rejects a release.
 */
export async function GET(req: NextRequest) {
  const g = await qualityGate("release", "quality.view");
  if (!g.ok) return g.response;
  const raw = req.nextUrl.searchParams.get("release");
  if (raw !== null && raw !== "" && !/^\d{1,9}$/.test(raw)) return json({ message: "release must be a release id." }, 422);
  try {
    const p = await buildReleasePayload(g.user, g.scope, raw ? Number(raw) : null);
    return p === "not_found" ? json({ message: "Release not found." }, 404) : json(p);
  } catch (e) {
    return e instanceof RiskError ? json({ message: e.message }, e.status) : failure(e, "load release quality");
  }
}

/** body: { action: acknowledge | dismiss | resolve | reopen, id, version, reason?, note? }. quality.manage_risks and an unrestricted viewer only. */
export async function PATCH(req: NextRequest) {
  const g = await qualityGate("release", "quality.manage_risks");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b || !Number.isInteger(b.id) || !Number.isInteger(b.version)) return json({ message: "Invalid request." }, 400);
  if (!["acknowledge", "dismiss", "resolve", "reopen"].includes(b.action as string)) return json({ message: "Unknown action." }, 422);
  try {
    const risk = await transitionQualityRisk(g.user, g.scope, { action: b.action as RiskAction, id: b.id as number, version: b.version as number, reason: typeof b.reason === "string" ? b.reason : null, note: typeof b.note === "string" ? b.note : null });
    return json({ risk });
  } catch (e) {
    return e instanceof RiskError ? json({ message: e.message }, e.status) : failure(e, "change the risk");
  }
}
