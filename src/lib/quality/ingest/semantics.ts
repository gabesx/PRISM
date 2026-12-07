// Test Execution semantics settings: one definition, used by the settings route (validation + audit) and by the ingest (safe reading).
// They only ever change how a Jira execution's COMPLETED ACTIVITY is classified. Nothing here can produce Passed, Failed or test-case coverage.

export const EXEC_DONE_KEY = "quality.execution_done_counts_as_executed";
export const EXEC_NEGATIVE_KEY = "quality.execution_negative_resolutions";
export const EXECUTION_SEMANTICS_KEYS = [EXEC_DONE_KEY, EXEC_NEGATIVE_KEY] as const;
export const DEFAULT_NEGATIVE_RESOLUTIONS = ["Issue Still Found"];
const MAX_NAMES = 20, MAX_LEN = 100;

/** A validation message for a submitted settings object, or null when the execution-semantics keys in it (if any) are acceptable. */
export function validateExecutionSettings(settings: Record<string, unknown>): string | null {
  if (EXEC_DONE_KEY in settings && typeof settings[EXEC_DONE_KEY] !== "boolean") return `${EXEC_DONE_KEY} must be true or false.`;
  if (EXEC_NEGATIVE_KEY in settings) {
    const v = settings[EXEC_NEGATIVE_KEY];
    if (!Array.isArray(v) || v.length > MAX_NAMES) return `${EXEC_NEGATIVE_KEY} must be a list of at most ${MAX_NAMES} resolution names.`;
    if (v.some((x) => typeof x !== "string" || x.trim() === "" || x.length > MAX_LEN || /[\u0000-\u001f<>]/.test(x))) return `${EXEC_NEGATIVE_KEY} entries must be 1 to ${MAX_LEN} characters without control characters.`;
  }
  return null;
}

/** What the audit row records for these keys: the VALUES before and after (they are not secrets, and the change alters how evidence is read). */
export function executionSemanticsAudit(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, { before: unknown; after: unknown }> {
  const out: Record<string, { before: unknown; after: unknown }> = {};
  for (const k of EXECUTION_SEMANTICS_KEYS) if (k in after && JSON.stringify(before[k]) !== JSON.stringify(after[k])) out[k] = { before: before[k] ?? null, after: after[k] };
  return out;
}

/** Reads a stored value safely: only an explicit boolean true turns the rule on; a malformed negative list falls back to the default. */
export function readExecutionSemantics(on: unknown, negatives: unknown): { doneCountsAsExecuted: boolean; negatives: string[] } {
  const ok = Array.isArray(negatives) && negatives.every((x) => typeof x === "string");
  return { doneCountsAsExecuted: on === true, negatives: ok ? (negatives as string[]) : [...DEFAULT_NEGATIVE_RESOLUTIONS] };
}
