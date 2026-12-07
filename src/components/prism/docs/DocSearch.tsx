"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";

// Full-text search in one repository's Markdown (GitHub code search, default branch, with the reader's own token). Searches when asked (Enter),
// not on every key: GitHub allows only a few code searches a minute.

type Hit = { path: string; fragments: string[] };
type State = { status: "idle" } | { status: "loading" } | { status: "error"; message: string } | { status: "done"; hits: Hit[]; term: string };

export default function DocSearch({ repoId, defaultBranch, branch }: { repoId: string; defaultBranch: string; branch: string }) {
  const [q, setQ] = useState("");
  const [state, setState] = useState<State>({ status: "idle" });
  const seq = useRef(0);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    const term = q.trim();
    if (term.length < 2) return setState({ status: "error", message: "Type at least two letters." });
    const mine = ++seq.current;
    setState({ status: "loading" });
    try {
      const res = await fetch(`/api/prism/docs/search?${new URLSearchParams({ repositoryId: repoId, q: term })}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { hits?: Hit[]; message?: string };
      if (mine !== seq.current) return;
      if (!res.ok || !Array.isArray(body.hits)) return setState({ status: "error", message: body.message ?? "Search is not available right now." });
      setState({ status: "done", hits: body.hits, term });
    } catch {
      if (mine === seq.current) setState({ status: "error", message: "Search is not available right now." });
    }
  }

  return (
    <div className="space-y-2">
      <form onSubmit={run} role="search" className="relative">
        <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
        <input value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value) setState({ status: "idle" }); }} type="search" placeholder="Search in documents…" aria-label="Search in documents" maxLength={100} className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500" />
      </form>
      <div role="status" aria-live="polite">
        {state.status === "loading" && <p className="px-1 text-[0.6875rem] text-slate-500">Searching…</p>}
        {state.status === "error" && <p className="px-1 text-[0.6875rem] text-red-700">{state.message}</p>}
      </div>
      {state.status === "done" && (
        <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white">
          <p className="border-b border-slate-100 px-3 py-1.5 text-[0.6875rem] text-slate-500">
            {state.hits.length === 0 ? `No document mentions “${state.term}”.` : `${state.hits.length} document${state.hits.length === 1 ? "" : "s"}`} on <span className="font-mono">{defaultBranch}</span>
            {branch !== defaultBranch ? ". Results open on the default branch." : ""}
          </p>
          <ul>
            {state.hits.map((h) => (
              <li key={h.path} className="border-b border-slate-100 last:border-0">
                <Link href={`/prism/docs/${encodeURIComponent(repoId)}/${h.path.split("/").map(encodeURIComponent).join("/")}`} className="block px-3 py-2 hover:bg-slate-50 focus:outline-none focus-visible:bg-slate-50">
                  <span className="block truncate font-mono text-xs font-semibold text-indigo-700">{h.path}</span>
                  {h.fragments.map((f, i) => <span key={i} className="mt-0.5 line-clamp-2 block text-[0.6875rem] text-slate-500">{f}</span>)}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
