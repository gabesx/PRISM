"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronsUpDown, Lock, Search } from "lucide-react";

// A searchable repository picker. Choosing another repository always goes to that repository's own page, with no document and no folder: the
// open document is cleared. The list is only the caller's own repositories (the server decided that); nothing here can widen it.
export type PickerRepo = { id: string; fullName: string };

export default function RepoPicker({ repositories, selected, branch }: { repositories: PickerRepo[]; selected: string | null; branch?: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const listId = useId();
  const current = repositories.find((r) => r.id === selected) ?? null;
  const shown = repositories.filter((r) => r.fullName.toLowerCase().includes(q.trim().toLowerCase()));

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  const choose = (id: string) => { setOpen(false); setQ(""); router.push(`/prism/docs/${encodeURIComponent(id)}`); };

  return (
    <div ref={wrap} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-left shadow-sm hover:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        <span className="flex min-w-0 items-center gap-2">
          <Lock size={14} aria-hidden="true" className="shrink-0 text-slate-400" />
          <span className="truncate font-mono text-xs font-semibold text-slate-900">{current ? current.fullName.split("/")[1] : "Select a repository"}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {current && branch ? <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[0.625rem] text-slate-600">{branch}</span> : null}
          <ChevronsUpDown size={14} aria-hidden="true" className="text-slate-400" />
        </span>
      </button>
      {open && (
        <div className="absolute inset-x-0 z-50 mt-1.5 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="border-b border-slate-100 p-2">
            <div className="relative">
              <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter repositories…" aria-label="Filter repositories" className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            </div>
          </div>
          <ul id={listId} role="listbox" aria-label="Your repositories" className="max-h-56 space-y-0.5 overflow-y-auto p-1.5">
            {shown.length === 0 ? <li className="px-3 py-4 text-center text-xs text-slate-500">No matching repositories</li> : shown.map((r) => (
              <li key={r.id} role="option" aria-selected={r.id === selected}>
                <button type="button" onClick={() => choose(r.id)} className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${r.id === selected ? "bg-indigo-50 text-indigo-800" : "text-slate-700 hover:bg-slate-100"}`}>
                  <span className="truncate font-mono text-xs font-semibold">{r.fullName}</span>
                  {r.id === selected && <Check size={14} aria-hidden="true" className="shrink-0 text-indigo-600" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
