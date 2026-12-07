// Classification stage rules. PURE (shared by the API and the dialog): they mirror the database CHECK constraints exactly.
export const CLASSIFY_STAGES = ["pre_release", "known_accepted", "post_release", "production_escape"] as const;
export const CLASSIFY_IMPACTS = ["confirmed", "none", "unknown"] as const;
export type ClassifyStage = (typeof CLASSIFY_STAGES)[number];
export type ClassifyImpact = (typeof CLASSIFY_IMPACTS)[number];
export const BASIS_MIN = 10, BASIS_MAX = 500;
export const DEFECT_KEY = /^[A-Za-z][A-Za-z0-9_]{1,19}-\d{1,9}$/;

export type ClassificationValues = { defectKey: string; stage: ClassifyStage; productionImpact: ClassifyImpact; releaseVersionId: number | null; basis: string };

export function parseClassification(raw: Record<string, unknown>): { ok: true; value: ClassificationValues } | { ok: false; message: string } {
  const key = typeof raw.defectKey === "string" ? raw.defectKey.trim() : "";
  if (!DEFECT_KEY.test(key)) return { ok: false, message: "defectKey must be a Jira issue key such as ABC-123." };
  if (typeof raw.stage !== "string" || !(CLASSIFY_STAGES as readonly string[]).includes(raw.stage)) return { ok: false, message: `stage must be one of ${CLASSIFY_STAGES.join(", ")}.` };
  if (typeof raw.productionImpact !== "string" || !(CLASSIFY_IMPACTS as readonly string[]).includes(raw.productionImpact)) return { ok: false, message: `productionImpact must be one of ${CLASSIFY_IMPACTS.join(", ")}.` };
  const stage = raw.stage as ClassifyStage, impact = raw.productionImpact as ClassifyImpact;
  let release: number | null = null;
  if (raw.releaseVersionId !== undefined && raw.releaseVersionId !== null && raw.releaseVersionId !== "") {
    if (typeof raw.releaseVersionId !== "number" || !Number.isInteger(raw.releaseVersionId) || raw.releaseVersionId < 1 || raw.releaseVersionId > 2_147_483_647) return { ok: false, message: "releaseVersionId must be a release id." };
    release = raw.releaseVersionId;
  }
  const basis = typeof raw.basis === "string" ? raw.basis.trim() : "";
  if (basis.length < BASIS_MIN || basis.length > BASIS_MAX) return { ok: false, message: `The basis is required: ${BASIS_MIN} to ${BASIS_MAX} characters explaining the evidence.` };
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(basis)) return { ok: false, message: "The basis must not contain control characters." };
  if (stage === "production_escape" && impact !== "confirmed") return { ok: false, message: "A production escape needs confirmed production impact." };
  if (stage === "production_escape" && release === null) return { ok: false, message: "A production escape needs the release it escaped into." };
  if (stage === "pre_release" && impact === "confirmed") return { ok: false, message: "A pre-release defect cannot have confirmed production impact." };
  return { ok: true, value: { defectKey: key, stage, productionImpact: impact, releaseVersionId: release, basis } };
}

