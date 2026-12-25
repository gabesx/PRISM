import { VIEW_PATHS, VIEW_TITLES } from "./pulls/http";

// The entries of the sidebar, in order: the one list that the sidebar and Settings > Sidebar read. An administrator may hide any that is not locked.
// "Pull Request List" (all) is the home page and can never be hidden.
export const SIDEBAR_HIDDEN_KEY = "prism.sidebar_hidden";
export const SIDEBAR_ENTRIES = [
  { id: "all", label: VIEW_TITLES.all, href: VIEW_PATHS.all, locked: true },
  { id: "authored", label: VIEW_TITLES.authored, href: VIEW_PATHS.authored, locked: false },
  { id: "assigned", label: VIEW_TITLES.assigned, href: VIEW_PATHS.assigned, locked: false },
  { id: "review-requests", label: VIEW_TITLES["review-requests"], href: VIEW_PATHS["review-requests"], locked: false },
  { id: "insights", label: "Insights", href: "/prism/insights", locked: false },
  { id: "docs", label: "GitHub Docs", href: "/prism/docs", locked: false },
] as const;
export type SidebarEntryId = (typeof SIDEBAR_ENTRIES)[number]["id"];
export const HIDEABLE_SIDEBAR_IDS: readonly string[] = SIDEBAR_ENTRIES.filter((e) => !e.locked).map((e) => e.id);

/** Before anyone saves the setting: Assigned to me and Review Request are hidden. */
export const DEFAULT_HIDDEN: readonly string[] = ["assigned", "review-requests"];

/** The stored value, cleaned: only known, hideable ids (a corrupt or hand-edited value can never hide the Pull Request List). */
export function cleanHidden(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === "string" && HIDEABLE_SIDEBAR_IDS.includes(x)))] : [];
}
