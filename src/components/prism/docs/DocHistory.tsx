"use client";

import { History } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import type { LastCommit } from "@/lib/prism/docs/github";
import { docHref } from "@/lib/prism/docs/href";
import type { DiffLine } from "@/lib/prism/pulls/diff";
import { timeAgo } from "@/lib/prism/time";

// "History": the versions of the open document. Each can be opened as it was, or compared with the version before it. Everything is read when asked for, with
// the reader's own GitHub token (server side).

type Change = { status: string; previousPath: string | null; additions: number; deletions: number; lines: DiffLine[] | null; truncated: boolean };
type Loaded<T> = "loading" | { error: string } | { value: T };

async function load<T>(url: string): Promise<Loaded<T>> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as T & { message?: string };
    return res.ok ? { value: body } : { error: body.message ?? "Not available right now." };
  } catch {
    return { error: "Not available right now." };
  }
}

const ROW: Record<DiffLine["kind"], string> = { add: "bg-emerald-50 text-emerald-900", del: "bg-red-50 text-red-900", ctx: "text-slate-700", hunk: "bg-slate-100 text-slate-500", note: "text-slate-500 italic" };
const SIGN: Partial<Record<DiffLine["kind"], string>> = { add: "+", del: "-" };
const SPOKEN: Partial<Record<DiffLine["kind"], string>> = { add: "Added: ", del: "Removed: " };

export function ChangeView({ change }: { change: Change }) {
  return (
    <div className="mt-2 space-y-2">
      <p className="text-[0.6875rem] text-slate-500">
        {change.status === "added" ? "The file was created here." : change.status === "removed" ? "The file was deleted here." : "Compared with the version before it."} {change.additions} added, {change.deletions} removed.
        {change.previousPath && <> Renamed from <code className="font-mono">{change.previousPath}</code>; older versions are listed under that name.</>}
        {change.truncated && " Only the first part is shown."}
      </p>
      {change.lines === null ? <p className="text-xs text-slate-500">GitHub offers no text comparison for this version.</p> : change.lines.length > 0 && (
        <div tabIndex={0} role="region" aria-label="Changes" className="max-h-96 overflow-auto rounded-lg border border-slate-200 bg-white font-mono text-[0.6875rem] leading-5 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <div className="min-w-max">
            {change.lines.map((l, i) => (
              <div key={i} className={`flex whitespace-pre px-2 ${ROW[l.kind]}`}>
                <span aria-hidden="true" className="w-4 shrink-0 select-none">{SIGN[l.kind] ?? ""}</span>
                <span>{SPOKEN[l.kind] && <span className="sr-only">{SPOKEN[l.kind]}</span>}{l.text || " "}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Version({ repoId, path, commit, open }: { repoId: string; path: string; commit: LastCommit; open: boolean }) {
  const [change, setChange] = useState<Loaded<Change> | null>(null);
  const [shown, setShown] = useState(false);
  const id = useId();
  const toggle = async () => {
    setShown(!shown);
    if (shown || (change && change !== "loading" && "value" in change)) return;
    setChange("loading");
    setChange(await load<Change>(`/api/prism/docs/change?${new URLSearchParams({ repositoryId: repoId, path, sha: commit.sha })}`));
  };
  const small = "rounded text-[0.6875rem] font-medium text-indigo-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";
  return (
    <li className="border-b border-slate-100 px-3 py-2.5 last:border-0">
      <p className="text-xs text-slate-800">{commit.message || "No message"}</p>
      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[0.6875rem] text-slate-500">
        <span>{commit.authorLogin ? `@${commit.authorLogin}` : (commit.authorName ?? "someone")}</span>
        {commit.date && <time dateTime={commit.date} title={commit.date}>{timeAgo(commit.date)}</time>}
        <span className="font-mono">{commit.sha.slice(0, 7)}</span>
        {open ? <span className="font-semibold text-slate-700">Open now</span> : <Link prefetch={false} href={docHref(repoId, path, "", commit.sha)} aria-label={`Open this version ${commit.sha.slice(0, 7)}`} className={small}>Open this version</Link>}
        <button type="button" onClick={() => void toggle()} aria-expanded={shown} aria-controls={id} aria-label={`What changed in ${commit.sha.slice(0, 7)}`} className={small}>What changed</button>
      </p>
      <div id={id} hidden={!shown}>
        <div role="status">{change === "loading" && <p className="mt-2 text-[0.6875rem] text-slate-500">Loading…</p>}{change && change !== "loading" && "error" in change && <p className="mt-2 text-[0.6875rem] text-red-700">{change.error}</p>}</div>
        {change && change !== "loading" && "value" in change && <ChangeView change={change.value} />}
      </div>
    </li>
  );
}

export default function DocHistory({ repoId, path, docRef }: { repoId: string; path: string; docRef: string | null }) {
  const [shown, setShown] = useState(false);
  const [commits, setCommits] = useState<LastCommit[]>([]);
  const [state, setState] = useState<{ status: "idle" | "loading" | "done"; page: number; more: boolean; error: string }>({ status: "idle", page: 0, more: false, error: "" });
  const id = useId();

  async function next() {
    if (state.status === "loading") return;
    const page = state.page + 1;
    setState({ ...state, status: "loading", error: "" });
    const r = await load<{ commits: LastCommit[]; more: boolean }>(`/api/prism/docs/history?${new URLSearchParams({ repositoryId: repoId, path, page: String(page), ...(docRef ? { ref: docRef } : {}) })}`);
    if (r === "loading") return;
    if ("error" in r) return setState({ ...state, status: "done", error: r.error });
    setCommits((c) => [...c, ...r.value.commits.filter((n) => !c.some((o) => o.sha === n.sha))]);
    setState({ status: "done", page, more: r.value.more, error: "" });
  }
  const toggle = () => {
    setShown(!shown);
    if (!shown && state.page === 0) void next();
  };

  return (
    <div className="mb-4">
      <button type="button" onClick={toggle} aria-expanded={shown} aria-controls={id} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        <History size={13} aria-hidden="true" />History
      </button>
      <div id={id} hidden={!shown} className="mt-2 rounded-xl border border-slate-200 bg-slate-50/60">
        <ul aria-label="Versions of this document">{commits.map((c) => <Version key={c.sha} repoId={repoId} path={path} commit={c} open={c.sha === docRef} />)}</ul>
        <div role="status" className="px-3 text-[0.6875rem]">
          {state.status === "loading" && <p className="py-2 text-slate-500">Loading versions…</p>}
          {state.error && <p className="py-2 text-red-700">{state.error}</p>}
          {state.status === "done" && !state.error && commits.length === 0 && <p className="py-2 text-slate-500">GitHub knows no versions of this file here.</p>}
        </div>
        {(state.more || state.error) && state.status !== "loading" && <button type="button" onClick={() => void next()} className="w-full rounded-b-xl px-3 py-2 text-xs font-medium text-indigo-700 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500">{state.error ? "Try again" : "Show older versions"}</button>}
      </div>
    </div>
  );
}
