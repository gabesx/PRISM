"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useEffectEvent, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { isImeComposing } from "@/lib/imeKey";
import type { QuickPull } from "@/lib/prism/pulls/quickSearch";
import { requestJson } from "./api";
import { fieldKind, opensSwitcher, switcherGroups, type RecentDoc, type SavedViewItem } from "./switcher";

const DEBOUNCE_MS = 200;
const isMac = () => /mac|iphone|ipad/i.test(navigator.platform);
const never = () => () => {};

/**
 * The quick switcher: a button in the sidebar, and Ctrl+K or Cmd+K. A native modal <dialog> (the browser contains the focus, handles Escape and gives the focus
 * back) around a combobox: the focus stays in the field, the arrows move through the results and Enter opens one. The results are real links.
 */
export default function QuickSwitcher() {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const id = useId();
  const mac = useSyncExternalStore(never, isMac, () => false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [views, setViews] = useState<SavedViewItem[]>([]);
  const [docs, setDocs] = useState<RecentDoc[]>([]);
  const [found, setFound] = useState<{ q: string; pulls: QuickPull[]; failed: boolean }>({ q: "", pulls: [], failed: false });

  const q = query.trim();
  const searching = q !== "" && found.q !== q;
  const groups = switcherGroups(query, { views, docs, pulls: found.pulls });
  const items = groups.flatMap((g) => g.items);
  const at = Math.min(active, items.length - 1);

  function show() {
    if (document.querySelector("dialog:modal")) return; // another dialog is open: it keeps the keyboard
    setQuery("");
    setActive(0);
    setFound({ q: "", pulls: [], failed: false });
    setOpen(true);
    dialog.current?.showModal();
    // Both are extras: when one cannot be read, its section is simply not there.
    void requestJson<{ views: SavedViewItem[] }>("/api/prism/views").then((r) => setViews(r.ok ? r.data.views : []));
    void requestJson<{ items: RecentDoc[] }>("/api/prism/docs/recent").then((r) => setDocs(r.ok ? r.data.items : []));
  }
  const close = () => dialog.current?.close();

  const onShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (dialog.current?.open) {
      // Pressed again: close it, and keep the browser's own Ctrl+K (its search bar) out of the way.
      if (opensSwitcher(e, "none", mac)) { e.preventDefault(); close(); }
      return;
    }
    if (!opensSwitcher(e, fieldKind(document.activeElement as HTMLElement | null), mac)) return;
    e.preventDefault();
    show();
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onShortcut(e);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  useEffect(() => {
    if (!open || q === "") return;
    let live = true;
    const t = setTimeout(() => {
      void requestJson<{ pullRequests: QuickPull[] }>(`/api/prism/switcher?q=${encodeURIComponent(q)}`).then((r) => {
        if (live) setFound({ q, pulls: r.ok ? r.data.pullRequests : [], failed: !r.ok });
      });
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, q]);

  const optionId = (i: number) => `${id}-option-${i}`;
  function move(to: number) {
    if (items.length === 0) return;
    const next = (to + items.length) % items.length;
    setActive(next);
    document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
  }
  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (isImeComposing(e.nativeEvent)) return;
    if (e.key === "ArrowDown") move(at + 1);
    else if (e.key === "ArrowUp") move(at - 1);
    else if (e.key === "Enter") document.getElementById(optionId(at))?.click(); // a real click on the link, so whatever guards links also guards this
    else return;
    e.preventDefault();
  }

  const status = searching ? "Searching…" : found.failed && q ? "Pull requests could not be searched. Try again." : items.length === 0 ? "Nothing found." : `${items.length} result${items.length === 1 ? "" : "s"}`;
  return (
    <>
      <button type="button" onClick={show} aria-keyshortcuts="Control+K Meta+K" title="Quick switcher"
        className="mb-3 flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 sb-collapsed:justify-center sb-collapsed:px-0">
        <Search size={16} aria-hidden="true" />
        <span className="sb-collapsed:sr-only">Quick switcher</span>
        <kbd aria-hidden="true" className="ml-auto rounded border border-slate-200 px-1.5 font-sans text-xs text-slate-600 sb-collapsed:hidden">{mac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <dialog ref={dialog} aria-label="Quick switcher" onClose={() => { if (!dialog.current?.open) setOpen(false); /* the event comes late: it may have been opened again */ }}
        onClick={(e) => { if (e.target === e.currentTarget) close(); /* the padding-free dialog itself is only hit through its backdrop */ }}
        className="mx-auto mb-auto mt-[12vh] max-h-[70vh] w-[calc(100vw-2rem)] max-w-xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-black/50 open:flex">
        {open && (
          <>
            <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 px-4 focus-within:ring-2 focus-within:ring-inset focus-within:ring-indigo-500">
              <Search size={18} aria-hidden="true" className="shrink-0 text-slate-500" />
              <input autoFocus type="text" role="combobox" aria-label="Go to a view, pull request or document" aria-expanded={items.length > 0} aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={items.length > 0 ? optionId(at) : undefined}
                autoComplete="off" spellCheck={false} maxLength={100} placeholder="View, pull request number or title, document…" value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKeyDown}
                className="min-w-0 flex-1 bg-transparent py-3.5 text-base outline-none placeholder:text-slate-500" />
              <button type="button" onClick={close} className="shrink-0 rounded-lg px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">Close</button>
            </div>
            <div id={`${id}-list`} role="listbox" aria-label="Results" className="min-h-0 overflow-y-auto p-2">
              {groups.map((g, gi) => {
                const before = groups.slice(0, gi).reduce((n, x) => n + x.items.length, 0);
                return (
                  <div key={g.title} role="group" aria-labelledby={`${id}-group-${gi}`} className="mb-2 last:mb-0">
                    <div id={`${id}-group-${gi}`} role="presentation" className="px-3 py-1.5 text-xs font-semibold text-slate-500">{g.title}</div>
                    {g.items.map((item, i) => {
                      const n = before + i;
                      return (
                        <Link key={item.key} id={optionId(n)} role="option" aria-selected={n === at} tabIndex={-1} prefetch={false} href={item.href} onClick={(e) => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey) close(); }} onMouseMove={() => { if (n !== at) setActive(n); }}
                          className={`block rounded-lg px-3 py-2 text-sm text-slate-900 ${n === at ? "bg-indigo-50 outline-2 -outline-offset-2 outline-indigo-500" : ""}`}>
                          <span className="block truncate">{item.label}</span>
                          {item.hint && <span className="block truncate text-xs text-slate-600">{item.hint}</span>}
                        </Link>
                      );
                    })}
                  </div>
                );
              })}
            </div>
            <p role="status" className="shrink-0 border-t border-slate-200 px-4 py-2 text-xs text-slate-600">{status}</p>
          </>
        )}
      </dialog>
    </>
  );
}
