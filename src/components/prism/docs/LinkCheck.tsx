"use client";

import { Link2Off } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { docHref } from "@/lib/prism/docs/href";
import { recall, remember } from "./readerMemory";

// "Check links": reads the repository's Markdown (the reader's own token, server side) and lists relative links, images and heading links that lead nowhere.

type Issue = { doc: string; line: number | null; kind: "link" | "image" | "anchor"; target: string; reason: "missing" | "outside" | "no_heading" };
type Result = { issues: Issue[]; checked: number; total: number; unreadable: number; truncated: boolean };
type State = { status: "idle" } | { status: "loading" } | { status: "error"; message: string } | { status: "done"; result: Result };

const WHY: Record<Issue["reason"], string> = { missing: "not in the repository", outside: "points outside the repository", no_heading: "no such heading" };
const WHAT: Record<Issue["kind"], string> = { link: "Link", image: "Image", anchor: "Heading link" };

export default function LinkCheck({ repoId, refParam }: { repoId: string; refParam: string | null }) {
  const key = `links:${repoId}:${refParam ?? ""}`; // kept while the documents with problems are opened
  const [state, setState] = useState<State>(() => recall<State>(key) ?? { status: "idle" });
  const seq = useRef(0);

  async function run() {
    const mine = ++seq.current;
    setState({ status: "loading" });
    try {
      const res = await fetch(`/api/prism/docs/linkcheck?${new URLSearchParams({ repositoryId: repoId, ...(refParam ? { ref: refParam } : {}) })}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as Partial<Result> & { message?: string };
      if (mine !== seq.current) return;
      if (!res.ok || !Array.isArray(body.issues)) return setState({ status: "error", message: body.message ?? "The check is not available right now." });
      const done: State = { status: "done", result: body as Result };
      remember(key, done);
      setState(done);
    } catch {
      if (mine === seq.current) setState({ status: "error", message: "The check is not available right now." });
    }
  }

  const byDoc = new Map<string, Issue[]>();
  if (state.status === "done") for (const i of state.result.issues) (byDoc.get(i.doc) ?? byDoc.set(i.doc, []).get(i.doc)!).push(i);

  return (
    <div className="space-y-2">
      <button type="button" onClick={() => void run()} disabled={state.status === "loading"} className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        <Link2Off size={14} aria-hidden="true" />{state.status === "loading" ? "Checking…" : "Check links and images"}
      </button>
      <div role="status" aria-live="polite">{state.status === "error" && <p className="px-1 text-[0.6875rem] text-red-700">{state.message}</p>}</div>
      {state.status === "done" && (
        <div className="max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white">
          <p className="border-b border-slate-100 px-3 py-1.5 text-[0.6875rem] text-slate-500">
            {state.result.issues.length === 0 ? "No broken links or images found" : `${state.result.issues.length} problem${state.result.issues.length === 1 ? "" : "s"}`} in {state.result.checked} of {state.result.total} document{state.result.total === 1 ? "" : "s"}
            {state.result.total > state.result.checked + state.result.unreadable ? " (the first 60 are checked)" : ""}
            {state.result.unreadable ? `; ${state.result.unreadable} could not be read` : ""}. Web addresses are not checked.{state.result.truncated ? " GitHub returned an incomplete file list for this very large repository, so missing files are not reported." : ""}
          </p>
          {[...byDoc.entries()].map(([doc, issues]) => (
            <div key={doc} className="border-b border-slate-100 px-3 py-2 last:border-0">
              <Link href={docHref(repoId, doc, "", refParam)} className="block truncate font-mono text-xs font-semibold text-indigo-700 hover:underline">{doc}</Link>
              <ul className="mt-1 space-y-0.5">
                {issues.map((i, n) => (
                  <li key={n} className="text-[0.6875rem] text-slate-600">
                    <span className="text-slate-500">{i.line ? `line ${i.line} · ` : ""}</span>{WHAT[i.kind]} <code className="rounded bg-red-50 px-1 font-mono text-red-700">{i.target}</code> <span className="text-slate-500">{WHY[i.reason]}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
