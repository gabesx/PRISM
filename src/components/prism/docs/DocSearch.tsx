"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { docHref } from "@/lib/prism/docs/href";
import { recall, remember } from "./readerMemory";

// Full-text search in Markdown documents (GitHub code search, default branches, with the reader's own token): in the open repository or in every repository
// they can read. Searches when asked (Enter), not on every key: GitHub allows only a few code searches a minute. The results stay while documents are opened.

type Hit = { repositoryId: string; repoFullName: string; path: string; fragments: string[] };
type Scope = "repo" | "all";
type Done = { status: "done"; hits: Hit[]; term: string; scope: Scope };
type State = { status: "idle" } | { status: "loading" } | { status: "error"; message: string } | Done;

/** `repository` is the open one, or null on the start page, where every repository is searched. */
export default function DocSearch({ repository }: { repository: { id: string; defaultBranch: string; branch: string } | null }) {
  const key = `search:${repository?.id ?? ""}`;
  const [state, setState] = useState<State>(() => recall<Done>(key) ?? { status: "idle" });
  const [q, setQ] = useState(state.status === "done" ? state.term : "");
  const [scope, setScope] = useState<Scope>(state.status === "done" ? state.scope : repository ? "repo" : "all");
  const seq = useRef(0);

  const clear = () => { seq.current++; remember(key, undefined); setState({ status: "idle" }); };
  async function run(e: React.FormEvent) {
    e.preventDefault();
    const term = q.trim();
    if (term.length < 2) return setState({ status: "error", message: "Type at least two letters." });
    const mine = ++seq.current;
    setState({ status: "loading" });
    try {
      const res = await fetch(`/api/prism/docs/search?${new URLSearchParams({ q: term, ...(repository && scope === "repo" ? { repositoryId: repository.id } : { scope: "all" }) })}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { hits?: Hit[]; message?: string };
      if (mine !== seq.current) return;
      if (!res.ok || !Array.isArray(body.hits)) return setState({ status: "error", message: body.message ?? "Search is not available right now." });
      const done: Done = { status: "done", hits: body.hits, term, scope };
      remember(key, done);
      setState(done);
    } catch {
      if (mine === seq.current) setState({ status: "error", message: "Search is not available right now." });
    }
  }

  return (
    <div className="space-y-2">
      <form onSubmit={run} role="search" className="space-y-1.5">
        <div className="relative">
          <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value) clear(); }} type="search" placeholder="Search in documents…" aria-label="Search in documents" maxLength={100} className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        </div>
        {repository && (
          <label className="flex items-center gap-1.5 px-1 text-[0.6875rem] text-slate-600">
            <input type="checkbox" checked={scope === "all"} onChange={(e) => setScope(e.target.checked ? "all" : "repo")} className="accent-indigo-600" />
            Search all my repositories
          </label>
        )}
      </form>
      <div role="status" aria-live="polite">
        {state.status === "loading" && <p className="px-1 text-[0.6875rem] text-slate-500">Searching…</p>}
        {state.status === "error" && <p className="px-1 text-[0.6875rem] text-red-700">{state.message}</p>}
      </div>
      {state.status === "done" && (
        <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white">
          <p className="border-b border-slate-100 px-3 py-1.5 text-[0.6875rem] text-slate-500">
            {state.hits.length === 0 ? `No document mentions “${state.term}”` : `${state.hits.length} document${state.hits.length === 1 ? "" : "s"}`} {repository && state.scope === "repo" ? <>on <span className="font-mono">{repository.defaultBranch}</span></> : "in your repositories"}.
            {state.scope === "all" || repository?.branch !== repository?.defaultBranch ? " Results open on the default branch." : ""}
          </p>
          <ul aria-label="Search results">
            {state.hits.map((h) => (
              <li key={`${h.repositoryId}/${h.path}`} className="border-b border-slate-100 last:border-0">
                <Link prefetch={false} href={docHref(h.repositoryId, h.path)} className="block px-3 py-2 hover:bg-slate-50 focus:outline-none focus-visible:bg-slate-50">
                  <span className="block truncate font-mono text-xs font-semibold text-indigo-700">{h.path}</span>
                  {state.scope === "all" && <span className="block truncate text-[0.6875rem] font-medium text-slate-600">{h.repoFullName.split("/")[1]}</span>}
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
