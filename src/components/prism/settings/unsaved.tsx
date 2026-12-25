"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";

export const LEAVE_QUESTION = "You have changes on this page that are not saved. Leave without saving them?";

type Click = Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;
/**
 * Does following this link take the reader away from the page inside the application? Not when it opens somewhere else (a new tab, a download), and not when it
 * loads a new document (another site, /api): the browser asks its own question there.
 */
export function leavesPage(link: { href: string; target: string; download: string }, here: string, click: Click): boolean {
  if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if ((link.target && link.target !== "_self") || link.download || !URL.canParse(link.href)) return false;
  const [to, from] = [new URL(link.href), new URL(here)];
  return to.origin === from.origin && to.pathname !== from.pathname && !to.pathname.startsWith("/api/");
}

const Report = createContext<(id: string, dirty: boolean) => void>(() => {});

/** Tells the guard around it whether this form has changes that are not saved. */
export function useUnsaved(dirty: boolean) {
  const report = useContext(Report);
  const id = useId();
  useEffect(() => {
    report(id, dirty);
    return () => report(id, false);
  }, [report, id, dirty]);
}

/**
 * Asks before unsaved changes are lost: by closing or reloading the tab (the browser's own question) or by any link in the application, the sidebar's included.
 * The Back button inside the application cannot be held.
 */
export function UnsavedGuard({ children }: { children: ReactNode }) {
  const forms = useRef(new Set<string>());
  const [dirty, setDirty] = useState(false);
  const report = useCallback((id: string, isDirty: boolean) => {
    if (isDirty) forms.current.add(id);
    else forms.current.delete(id);
    setDirty(forms.current.size > 0);
  }, []);
  useEffect(() => {
    if (!dirty) return; // a beforeunload listener keeps a page out of the back/forward cache, so it exists only while it is needed
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    const onClick = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest("a") : null;
      if (!link?.href || !leavesPage(link, window.location.href, e) || window.confirm(LEAVE_QUESTION)) return;
      e.preventDefault();
      e.stopPropagation(); // before the router's own click handler sees it
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("click", onClick, true);
    };
  }, [dirty]);
  return <Report value={report}>{children}</Report>;
}
