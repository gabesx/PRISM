"use client";

import Link from "next/link";
import { ListFilter } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { filterPaths } from "./filterPaths";
import { recall, remember } from "./readerMemory";

// The scrolling file list around the server's FileTree: a file-name filter, and the folders and scroll position kept while going from document to document.
// The filter reads the links the tree already drew, so the file list is not sent to the browser a second time.

const MAX_SHOWN = 100;

export default function FilesPane({ repoId, activePath, children }: { repoId: string; activePath: string | null; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ path: string; href: string }[]>([]);
  const foldersKey = `folders:${repoId}`;
  const scrollKey = `files-scroll:${repoId}`;

  // Folders as the person left them; those around the open document always open.
  useLayoutEffect(() => {
    const kept = recall<Map<string, boolean>>(foldersKey);
    for (const d of box.current?.querySelectorAll<HTMLDetailsElement>("details[data-folder]") ?? []) {
      const path = d.dataset.folder!;
      if (activePath?.startsWith(`${path}/`)) d.open = true;
      else if (kept?.has(path)) d.open = kept.get(path)!;
    }
  }, [children, activePath, foldersKey]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.scrollTop = recall<number>(scrollKey) ?? 0;
    const open = el.querySelector('a[aria-current="page"]');
    if (!open) return;
    const a = open.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    if (a.top < b.top || a.bottom > b.bottom) el.scrollTop += a.top - b.top - b.height / 3; // only the list moves, never the page
  }, [activePath, scrollKey]);

  // "toggle" does not bubble, so it is caught on the way down.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onToggle = (e: Event) => {
      const d = e.target as HTMLDetailsElement;
      if (d.dataset.folder === undefined) return;
      remember(foldersKey, new Map(recall<Map<string, boolean>>(foldersKey)).set(d.dataset.folder, d.open));
    };
    el.addEventListener("toggle", onToggle, true);
    return () => el.removeEventListener("toggle", onToggle, true);
  }, [foldersKey]);

  const filter = (value: string) => {
    setQ(value);
    const links = new Map([...(box.current?.querySelectorAll<HTMLAnchorElement>("a[data-file]") ?? [])].map((a) => [a.dataset.file!, a.getAttribute("href")!]));
    setFound(filterPaths([...links.keys()], value).map((path) => ({ path, href: links.get(path)! })));
  };
  const filtering = q.trim() !== "";

  return (
    <>
      <div className="relative border-b border-slate-200 bg-white px-3 py-2">
        <ListFilter size={14} aria-hidden="true" className="pointer-events-none absolute left-5.5 top-1/2 -translate-y-1/2 text-slate-400" />
        <input type="search" value={q} onChange={(e) => filter(e.target.value)} placeholder="Filter files by name…" aria-label="Filter files by name" maxLength={200} className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500" />
      </div>
      <p role="status" className="sr-only">{filtering ? `${found.length} matching ${found.length === 1 ? "file" : "files"}` : ""}</p>
      {filtering && (
        <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
          {found.length === 0 ? <p className="px-2 py-6 text-center text-xs text-slate-500">No file matches. Only files that can be opened in this list are searched.</p> : (
            <ul aria-label="Matching files" className="space-y-0.5">
              {found.slice(0, MAX_SHOWN).map((f) => (
                <li key={f.path}><Link prefetch={false} href={f.href} onClick={() => setQ("")} className="block break-all rounded-lg px-2 py-1.5 font-mono text-xs text-slate-700 hover:bg-slate-200/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">{f.path}</Link></li>
              ))}
            </ul>
          )}
          {found.length > MAX_SHOWN && <p className="px-2 py-2 text-center text-[0.6875rem] text-slate-500">Showing the first {MAX_SHOWN}. Type more to narrow the list.</p>}
        </div>
      )}
      <div ref={box} hidden={filtering} onScroll={(e) => remember(scrollKey, e.currentTarget.scrollTop)} className="min-h-0 flex-1 overflow-y-auto p-2.5">{children}</div>
    </>
  );
}
