// Which sidebar entries an administrator may hide (Settings > Sidebar). "Pull Request List" (all) is the home page and can never be hidden.
export const SIDEBAR_HIDDEN_KEY = "prism.sidebar_hidden";
export const SIDEBAR_ENTRIES = [
  { id: "all", label: "Pull Request List", locked: true },
  { id: "authored", label: "Authored by me", locked: false },
  { id: "assigned", label: "Assigned to me", locked: false },
  { id: "review-requests", label: "Review Request", locked: false },
  { id: "docs", label: "GitHub Docs", locked: false },
] as const;
export type SidebarEntryId = (typeof SIDEBAR_ENTRIES)[number]["id"];
export const HIDEABLE_SIDEBAR_IDS: readonly string[] = SIDEBAR_ENTRIES.filter((e) => !e.locked).map((e) => e.id);

/** Before anyone saves the setting: only Pull Request List, Authored by me and GitHub Docs are shown. */
export const DEFAULT_HIDDEN: readonly string[] = ["assigned", "review-requests"];

/** The stored value, cleaned: only known, hideable ids (a corrupt or hand-edited value can never hide the Pull Request List). */
export function cleanHidden(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === "string" && HIDEABLE_SIDEBAR_IDS.includes(x)))] : [];
}
