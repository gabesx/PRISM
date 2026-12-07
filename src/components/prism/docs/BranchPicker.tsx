"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronsUpDown, GitBranch, Search } from "lucide-react";

// A searchable branch picker. The list is fetched when it is first opened, with the caller's own GitHub token (server side), so it only holds branches
// they can already see. Choosing a branch goes to the repository page on that branch with no document open: the same file may not exist there.
const SHOWN = 100; // the list is searchable; this only bounds how many rows are drawn at once

export default function BranchPicker({ repoId, current, defaultBranch }: { repoId: string; current: string; defaultBranch: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [list, setList] = useState<{ branches: string[]; complete: boolean } | "loading" | "error">("loading");
  const asked = useRef(false);
  const wrap = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  async function toggle() {
    setOpen((o) => !o);
    if (asked.current) return;
    asked.current = true;
    try {
      const res = await fetch(`/api/prism/docs/branches?repositoryId=${encodeURIComponent(repoId)}`, { cache: "no-store" });
      const b = (await res.json()) as { branches?: string[]; complete?: boolean };
      if (!res.ok || !Array.isArray(b.branches)) throw new Error("bad");
      setList({ branches: b.branches, complete: b.complete !== false });
    } catch {
      asked.current = false;
      setList("error");
    }
  }

  const choose = (name: string) => {
    setOpen(false);
    setQ("");
    router.push(`/prism/docs/${encodeURIComponent(repoId)}${name === defaultBranch ? "" : `?${new URLSearchParams({ ref: name }).toString()}`}`);
  };
  const needle = q.trim().toLowerCase();
  const all = Array.isArray((list as { branches?: string[] }).branches) ? (list as { branches: string[] }).branches : [];
  const matches = all.filter((b) => b.toLowerCase().includes(needle));

  return (
    <div ref={wrap} className="relative">
      <button type="button" onClick={() => void toggle()} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={`Branch: ${current}`} className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-left shadow-sm hover:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        <span className="flex min-w-0 items-center gap-2">
          <GitBranch size={14} aria-hidden="true" className="shrink-0 text-slate-400" />
          <span className="truncate font-mono text-xs text-slate-700">{current}</span>
        </span>
        <ChevronsUpDown size={14} aria-hidden="true" className="shrink-0 text-slate-400" />
      </button>
      {open && (
        <div className="absolute inset-x-0 z-50 mt-1.5 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="border-b border-slate-100 p-2">
            <div className="relative">
              <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter branches…" aria-label="Filter branches" className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
          </div>
          {list === "loading" ? <p className="px-3 py-4 text-center text-xs text-slate-500">Loading branches…</p> : list === "error" ? <p role="alert" className="px-3 py-4 text-center text-xs text-red-700">Could not load the branches. Close and try again.</p> : (
            <ul id={listId} role="listbox" aria-label="Branches" className="max-h-56 space-y-0.5 overflow-y-auto p-1.5">
              {matches.length === 0 ? <li className="px-3 py-4 text-center text-xs text-slate-500">No matching branches</li> : matches.slice(0, SHOWN).map((b) => (
                <li key={b} role="option" aria-selected={b === current}>
                  <button type="button" onClick={() => choose(b)} className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${b === current ? "bg-indigo-50 text-indigo-800" : "text-slate-700 hover:bg-slate-100"}`}>
                    <span className="truncate font-mono text-xs">{b}{b === defaultBranch && <span className="ml-1.5 text-[0.625rem] text-slate-500">default</span>}</span>
                    {b === current && <Check size={14} aria-hidden="true" className="shrink-0 text-indigo-600" />}
                  </button>
                </li>
              ))}
              {matches.length > SHOWN && <li className="px-3 py-2 text-center text-[0.6875rem] text-slate-500">Showing the first {SHOWN}. Type to narrow the list.</li>}
              {!list.complete && <li className="px-3 py-2 text-center text-[0.6875rem] text-amber-700">Only the first {all.length} branches are listed.</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
