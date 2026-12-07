/**
 * Decisions for the unsaved-changes guard, kept pure so they can be unit-tested. The browser plumbing is in
 * useUnsavedChanges.tsx.
 *
 * How Back is caught: while a form has unsaved edits, the guard adds one history entry with the same URL (the
 * "sentinel") on top of the page's own. Pressing Back then pops only the sentinel, which fires `popstate` while the page
 * is still mounted — so it can be intercepted, and Stay simply puts the sentinel back.
 *
 *   history:  [ previous ] [ this page ] [ sentinel ]      <- Back lands on "this page"
 */

export const GUARD_KEY = "__unsavedGuard";

export const isGuardEntry = (state: unknown): boolean =>
  typeof state === "object" && state !== null && (state as Record<string, unknown>)[GUARD_KEY] === true;

export type PopDecision =
  /** The guard's own doing, or a pop onto the sentinel (Forward after Back): swallow it, nothing to ask. */
  | "swallow"
  /** One step Back from the sentinel onto the page: ask Stay or Discard. */
  | "prompt"
  /** Back pressed again while the question is still open: undo it (go forward) so the page and the question stay put. */
  | "restore"
  /** Anything else (a multi-step jump from the history menu, or a leave the user already confirmed): let the app handle it. */
  | "pass";

export function classifyPopstate(input: { state: unknown; hrefNow: string; guardHref: string; bypass: boolean; swallow: boolean; dialogOpen: boolean }): PopDecision {
  if (input.swallow) return "swallow";
  if (input.bypass) return "pass";
  if (isGuardEntry(input.state)) return "swallow";
  if (input.hrefNow === input.guardHref) return "prompt";
  // The sentinel is already spent while the question is open, so a second Back would walk off the page unconfirmed.
  return input.dialogOpen ? "restore" : "pass";
}

/** Should following this link be held for confirmation? Same-page links, new-tab links and non-web links are not. */
export function linkLeavesPage(link: { href: string; target: string; download: boolean }, here: { href: string; origin: string }): boolean {
  if (link.target === "_blank" || link.download) return false;
  let url: URL;
  try {
    url = new URL(link.href, here.href);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const now = new URL(here.href);
  return !(url.origin === now.origin && url.pathname === now.pathname && url.search === now.search);
}
