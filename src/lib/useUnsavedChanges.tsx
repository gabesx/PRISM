"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { GUARD_KEY, classifyPopstate, isGuardEntry, linkLeavesPage } from "@/lib/unsavedNavigation";

/**
 * Protects unsaved edits on a page. What it covers:
 *
 *  - Closing or reloading the tab: the browser's own prompt (its text cannot be changed).
 *  - Clicking any link to another page, in the page or the header: a Stay / Discard dialog.
 *  - Browser Back: the same dialog, using a one-entry history sentinel (see unsavedNavigation.ts).
 *
 * What it cannot cover: a multi-step jump from the browser's history menu (it goes straight to the app), and code that
 * calls router.push itself. The guard leaves no trace: the sentinel is removed when the edits are saved or discarded, and
 * before any confirmed leave, so Back never lands on a dead duplicate of the page.
 */
export function useUnsavedChanges(dirty: boolean): { dialog: ReactNode } {
  const router = useRouter();
  const [pending, setPending] = useState<{ discard: () => void; stay: () => void } | null>(null);
  const dirtyRef = useRef(dirty);
  const bypass = useRef(false); // a leave the user confirmed: no prompt, no guard
  const swallow = useRef(false); // the next popstate is our own
  const waiter = useRef<(() => void) | null>(null); // resolves popSentinel once that pop has been seen
  const guardHref = useRef("");
  const unmounted = useRef(false);
  const openRef = useRef(false);

  const onSentinel = () => isGuardEntry(window.history.state);

  /** Remove the sentinel without involving the app's router; resolves once the browser has moved. */
  const popSentinel = useCallback((): Promise<void> => {
    if (!onSentinel()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      const own = (e: Event) => {
        e.stopImmediatePropagation(); // used when the guard's own listener is already gone (edits saved in place)
        finish();
      };
      const finish = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        swallow.current = false;
        waiter.current = null;
        window.removeEventListener("popstate", own, true);
        resolve();
      };
      const timer = window.setTimeout(finish, 1000); // never hang a leave on a pop that does not come
      swallow.current = true;
      waiter.current = finish;
      window.addEventListener("popstate", own, true);
      window.history.back();
    });
  }, []);

  const pushSentinel = useCallback(() => {
    if (onSentinel()) return; // StrictMode runs effects twice; never stack two
    guardHref.current = window.location.href;
    // keep the router's own state on the new entry, or Next treats it as foreign and reloads the page on Back
    window.history.pushState({ ...(window.history.state ?? {}), [GUARD_KEY]: true }, "", window.location.href);
  }, []);

  const ask = useCallback((leave: () => void, restore: () => void) => {
    if (openRef.current) return; // one prompt at a time
    openRef.current = true;
    setPending({
      discard: () => {
        openRef.current = false;
        setPending(null);
        leave();
      },
      stay: () => {
        openRef.current = false;
        setPending(null);
        restore();
      },
    });
  }, []);

  useEffect(() => {
    dirtyRef.current = dirty; // read later, from a microtask, to tell "saved in place" from "still editing"
  });

  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);

  useEffect(() => {
    if (!dirty) return;
    bypass.current = false;
    pushSentinel();

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (bypass.current) return;
      e.preventDefault();
      e.returnValue = "";
    };

    const onPop = (e: PopStateEvent) => {
      const decision = classifyPopstate({ state: e.state, hrefNow: window.location.href, guardHref: guardHref.current, bypass: bypass.current, swallow: swallow.current, dialogOpen: openRef.current });
      if (decision === "pass") return; // the app's router handles it
      e.stopImmediatePropagation(); // ours: the router must not re-render for it
      if (swallow.current) {
        if (waiter.current) waiter.current();
        else swallow.current = false;
        return;
      }
      if (decision === "restore") {
        swallow.current = true; // the Forward below is ours too
        window.history.forward();
        return;
      }
      if (decision === "prompt") {
        // The sentinel went with that Back. Put it straight back, so pressing Back again while the question is open pops
        // the sentinel again instead of walking off the page; Stay then has nothing left to do.
        pushSentinel();
        ask(
          () => {
            bypass.current = true;
            // with the sentinel on top (the usual case) it takes two steps back to leave: over the sentinel, then off the page
            window.history.go(onSentinel() ? -2 : -1);
          },
          () => {}
        );
      }
    };

    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || !linkLeavesPage({ href: a.href, target: a.target, download: a.hasAttribute("download") }, { href: window.location.href, origin: window.location.origin })) return;
      e.preventDefault();
      e.stopPropagation(); // before Next's own link handler
      const url = new URL(a.href, window.location.href);
      ask(
        async () => {
          bypass.current = true; // also silences beforeunload for an external link
          await popSentinel(); // so the destination does not sit above a dead duplicate of this page
          if (url.origin === window.location.origin) router.push(url.pathname + url.search + url.hash);
          else window.location.assign(url.href);
        },
        () => {}
      );
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("popstate", onPop, true); // capture: before the router's listener
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("popstate", onPop, true);
      document.removeEventListener("click", onClick, true);
      // Edits saved or discarded in place (not navigated away): take the sentinel back off the history.
      queueMicrotask(() => {
        if (!unmounted.current && !dirtyRef.current && !bypass.current) void popSentinel();
      });
    };
  }, [dirty, ask, popSentinel, pushSentinel, router]);

  return { dialog: pending ? <UnsavedChangesDialog onStay={pending.stay} onDiscard={pending.discard} /> : null };
}

function UnsavedChangesDialog({ onStay, onDiscard }: { onStay: () => void; onDiscard: () => void }) {
  const stayRef = useRef<HTMLButtonElement>(null);
  const discardRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    stayRef.current?.focus();
    return () => previous?.focus?.();
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onStay();
    } else if (e.key === "Tab") {
      // two buttons: keep focus inside the dialog
      e.preventDefault();
      (document.activeElement === stayRef.current ? discardRef : stayRef).current?.focus();
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/40 px-4" onKeyDown={onKeyDown}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title" aria-describedby="unsaved-desc" className="w-full max-w-sm rounded-xl bg-white p-6 shadow-xl">
        <h2 id="unsaved-title" className="text-base font-semibold text-slate-900">
          Discard unsaved changes?
        </h2>
        <p id="unsaved-desc" className="mt-2 text-sm text-slate-600">
          You have changes that are not saved. If you leave this page they will be lost.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button ref={discardRef} type="button" onClick={onDiscard} className="rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600">
            Discard changes
          </button>
          <button ref={stayRef} type="button" onClick={onStay} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600">
            Stay on page
          </button>
        </div>
      </div>
    </div>
  );
}
