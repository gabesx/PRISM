import { isValidDateStr } from "./dates";

// Release tracking for a Test Completion Report: when the release went (or goes) live, and a short checklist. Pure, so the
// rules are the same on the server (what is accepted and saved) and in the browser (what is shown).

export type ChecklistItem = { label: string; done: boolean };

export const CHECKLIST_MAX_ITEMS = 12;
export const CHECKLIST_LABEL_MAX = 120;

export const DEFAULT_CHECKLIST: readonly string[] = [
  "Test report signed off",
  "Release deployed to production",
  "Post-release smoke test passed",
  "Stakeholders notified",
];

export const defaultChecklist = (): ChecklistItem[] => DEFAULT_CHECKLIST.map((label) => ({ label, done: false }));

/** The checklist as saved, or the default one when nothing was ever saved (so a report always shows something to tick). */
export function readChecklist(stored: unknown): ChecklistItem[] {
  const parsed = parseChecklist(stored);
  return parsed && parsed.length > 0 ? parsed : defaultChecklist();
}

/** A checklist from a request: up to 12 items, each a non-empty label of up to 120 characters and a true/false. Null means reject. */
export function parseChecklist(value: unknown): ChecklistItem[] | null {
  if (!Array.isArray(value) || value.length > CHECKLIST_MAX_ITEMS) return null;
  const out: ChecklistItem[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const { label, done } = entry as Record<string, unknown>;
    if (typeof label !== "string" || typeof done !== "boolean") return null;
    const text = label.trim();
    if (!text || text.length > CHECKLIST_LABEL_MAX) return null;
    out.push({ label: text, done });
  }
  return out;
}

/** The release date from a request: a real Y-m-d date, or "" / null for none. `undefined` means invalid. */
export function parseReleasedOn(value: unknown): string | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  return typeof value === "string" && isValidDateStr(value) ? value : undefined;
}

export type ReleaseState = { kind: "released"; date: string } | { kind: "scheduled"; date: string } | { kind: "not_released" };

/** Released once the date has arrived (today counts), scheduled while it is still ahead, not released with no date. */
export function releaseState(releasedOn: string | null | undefined, today: string): ReleaseState {
  if (!releasedOn) return { kind: "not_released" };
  return releasedOn <= today ? { kind: "released", date: releasedOn } : { kind: "scheduled", date: releasedOn };
}

export function checklistProgress(items: readonly ChecklistItem[]): { done: number; total: number } {
  return { done: items.filter((i) => i.done).length, total: items.length };
}
