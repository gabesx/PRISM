import { SIDEBAR_ENTRIES } from "@/lib/prism/sidebar";
import type { QuickPull } from "@/lib/prism/pulls/quickSearch";

// What the quick switcher offers, and when its shortcut opens it. Pure, so both are tested directly.

export type SwitcherItem = { key: string; label: string; hint?: string; href: string };
export type SwitcherGroup = { title: string; items: SwitcherItem[] };
export type SavedViewItem = { id: number; name: string; href: string };
export type RecentDoc = { repositoryId: string; repoFullName: string; path: string; ref: string | null; pinned: boolean; href: string };

const PAGES: SwitcherItem[] = [...SIDEBAR_ENTRIES.map((e) => ({ key: `page-${e.id}`, label: e.label, href: e.href })), { key: "page-notifications", label: "Notifications", href: "/prism/notifications" }];
const MAX_DOCS = 8;

/** Every word typed must be in the text, in any order and case. */
export function matches(query: string, text: string): boolean {
  const t = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((w) => t.includes(w));
}

/** The groups to show, without the empty ones. The pull requests were already matched by the server. */
export function switcherGroups(query: string, data: { views: SavedViewItem[]; docs: RecentDoc[]; pulls: QuickPull[] }): SwitcherGroup[] {
  const q = query.trim();
  const groups: SwitcherGroup[] = [
    { title: "Go to", items: PAGES.filter((p) => matches(q, p.label)) },
    { title: "Saved views", items: data.views.filter((v) => matches(q, v.name)).map((v) => ({ key: `view-${v.id}`, label: v.name, href: v.href })) },
    { title: "Pull requests", items: q ? data.pulls.map((p) => ({ key: `pull-${p.id}`, label: p.title, hint: `${p.repository}#${p.number}, ${p.state}`, href: `/prism/pull-requests/${p.id}` })) : [] },
    { title: "Recent documents", items: data.docs.filter((d) => matches(q, `${d.repoFullName} ${d.path}`)).slice(0, MAX_DOCS).map((d) => ({ key: `doc-${d.repositoryId}-${d.ref ?? ""}-${d.path}`, label: d.path, hint: d.ref ? `${d.repoFullName}, ${d.ref}` : d.repoFullName, href: d.href })) },
  ];
  return groups.filter((g) => g.items.length > 0);
}

type KeyPress = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "repeat" | "defaultPrevented">;
/**
 * Does this key press open the switcher? Ctrl+K or Cmd+K, except where it already means something to someone who is typing: in a text area or rich text it
 * is commonly "insert link", and on a Mac Ctrl+K deletes to the end of the line in every text field.
 */
export function opensSwitcher(e: KeyPress, field: "none" | "line" | "text", mac: boolean): boolean {
  if (e.key.toLowerCase() !== "k" || e.ctrlKey === e.metaKey || e.altKey || e.shiftKey || e.repeat || e.defaultPrevented) return false;
  if (field === "text") return false;
  return field === "none" || !(mac && e.ctrlKey);
}

const NOT_TYPED = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"]);
/** What kind of field has the focus: a one-line text field, a larger text, or none that takes text. */
export function fieldKind(el: { tagName: string; type?: string; isContentEditable?: boolean } | null): "none" | "line" | "text" {
  if (!el) return "none";
  if (el.isContentEditable || el.tagName === "TEXTAREA") return "text";
  return el.tagName === "INPUT" && !NOT_TYPED.has(el.type ?? "text") ? "line" : "none";
}
