// The checks of a pull request's head commit, summarised honestly. "All passed" is only ever said when every reported check finished well AND the list
// is known to be complete; running, failing, cancelled, missing and cut-off results each have their own wording. PRISM cannot know which checks are
// REQUIRED (that needs a permission it does not hold), so it never says "required checks passed".

export type CheckRowIn = { kind: string; name: string; status: string; conclusion: string | null; detailsUrl: string | null; startedAt: Date | null; completedAt: Date | null };
export type CheckCategory = "failed" | "running" | "attention" | "passed" | "skipped";
export type CheckItem = { kind: string; name: string; category: CheckCategory; status: string; conclusion: string | null; detailsUrl: string | null; durationSeconds: number | null };
export type ChecksSummary = {
  overall: "passed" | "failed" | "running" | "attention" | "none" | "incomplete";
  total: number;
  counts: Record<CheckCategory, number>;
  items: CheckItem[];
  partial: boolean;
};

const FAILED = new Set(["failure", "timed_out", "error", "startup_failure"]);
const ATTENTION = new Set(["cancelled", "action_required", "stale"]);
const SKIPPED = new Set(["skipped", "neutral"]);

/** A link from GitHub is only ever shown if it is an https URL. */
export const safeHttpsUrl = (u: string | null): string | null => {
  if (!u) return null;
  try {
    const url = new URL(u);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
};

export function categorise(status: string, conclusion: string | null): CheckCategory {
  if (status !== "completed") return "running"; // queued, in_progress, pending
  const c = (conclusion ?? "").toLowerCase();
  if (FAILED.has(c)) return "failed";
  if (ATTENTION.has(c)) return "attention";
  if (SKIPPED.has(c)) return "skipped";
  if (c === "success") return "passed";
  return "attention"; // a completed check with a result we do not know is never counted as passed
}

const ORDER: Record<CheckCategory, number> = { failed: 0, running: 1, attention: 2, passed: 3, skipped: 4 };

export function summarizeChecks(rows: CheckRowIn[], partial: boolean): ChecksSummary {
  const items: CheckItem[] = rows.map((r) => ({
    kind: r.kind, name: r.name, category: categorise(r.status, r.conclusion), status: r.status, conclusion: r.conclusion, detailsUrl: safeHttpsUrl(r.detailsUrl),
    durationSeconds: r.startedAt && r.completedAt && r.completedAt >= r.startedAt ? Math.round((r.completedAt.getTime() - r.startedAt.getTime()) / 1000) : null,
  }));
  items.sort((a, b) => ORDER[a.category] - ORDER[b.category] || a.name.localeCompare(b.name));
  const counts: Record<CheckCategory, number> = { failed: 0, running: 0, attention: 0, passed: 0, skipped: 0 };
  for (const i of items) counts[i.category]++;
  let overall: ChecksSummary["overall"];
  if (items.length === 0) overall = "none";
  else if (counts.failed > 0) overall = "failed";
  else if (counts.running > 0) overall = "running";
  else if (counts.attention > 0) overall = "attention";
  else if (partial) overall = "incomplete";
  else overall = "passed";
  return { overall, total: items.length, counts, items, partial };
}

export const OVERALL_LABEL: Record<ChecksSummary["overall"], string> = {
  passed: "All reported checks passed",
  failed: "Some checks failed",
  running: "Checks are still running",
  attention: "Some checks need attention",
  incomplete: "Passed so far, but more checks exist than were read",
  none: "No checks reported",
};
