"use client";

import { useEffect, useRef, useState } from "react";
import { JiraKey } from "@/components/performance/report/JiraKey";
import { DEFAULT_PAGE_SIZE, pageRangeLabel } from "@/lib/workload/params";
import { blockedText, focusRing, num, Table, td, type DrillPage, type DrillTarget, type Load } from "./distShared";

export function drillUrl(target: { dimension: string; value: string }, query: string, page: number, pageSize = DEFAULT_PAGE_SIZE): string {
  const base = new URLSearchParams([["dimension", target.dimension], ["value", target.value], ["page", String(page)], ["pageSize", String(pageSize)]]).toString();
  return `/api/performance/workload/distribution/drilldown?${base}${query ? `&${query}` : ""}`;
}

/** Prev / Next controls with an "x–y of N" label. Prev is disabled on the first page, Next on the last. */
export function DrillPager({ page, pageSize, total, pageCount, onPage }: { page: number; pageSize: number; total: number; pageCount: number; onPage: (p: number) => void }) {
  const btn = `rounded-lg border border-slate-300 px-3 py-1 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;
  return (
    <nav aria-label="Issue pages" className="mb-2 flex items-center gap-3">
      <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className={btn}>Previous</button>
      <p role="status" className="text-sm text-slate-600">{pageRangeLabel(page, pageSize, total)}</p>
      <button type="button" disabled={page >= pageCount} onClick={() => onPage(page + 1)} className={btn}>Next</button>
    </nav>
  );
}

/** The loaded result: total and paging state, then the issue table. */
export function DrillResults({ data, label, jiraBaseUrl, onPage }: { data: DrillPage; label: string; jiraBaseUrl: string | null; onPage: (p: number) => void }) {
  if (data.total === 0) return <p className="text-sm text-slate-500">No issues.</p>;
  return (
            <>
              <DrillPager page={data.page} pageSize={data.pageSize} total={data.total} pageCount={data.pageCount} onPage={onPage} />
              {data.rows.length === 0 && <p className="mb-2 text-sm text-slate-500">This page is past the last issue; go back.</p>}
              <Table caption={`Issues: ${label}`} head={[{ label: "Key" }, { label: "Summary" }, { label: "Status" }, { label: "Priority" }, { label: "Type" }, { label: "Project" }, { label: "Squad" }, { label: "Points", right: true }, { label: "Age (days)", right: true }, { label: "Blocked" }, { label: "Sprint" }, ...(data.rows.some((r) => r.assignee) ? [{ label: "Assignee" }] : [])]}>
                {data.rows.map((r) => {
                  const hasAssignee = data.rows.some((x) => x.assignee);
                  return (
                    <tr key={r.key}>
                      <th scope="row" className={`${td} whitespace-nowrap font-medium`}><JiraKey base={jiraBaseUrl} issueKey={r.key} /></th>
                      <td className={`${td} min-w-48`}>{r.summary ?? "-"}</td>
                      <td className={td}>{r.status || "-"}</td><td className={td}>{r.priority ?? "-"}</td><td className={td}>{r.type ?? "-"}</td><td className={td}>{r.project ?? "-"}</td><td className={td}>{r.squad ?? "No squad"}</td>
                      <td className={`${td} text-right tabular-nums`}>{num(r.points)}</td><td className={`${td} text-right tabular-nums`}>{r.ageDays ?? "-"}</td>
                      <td className={td}>{blockedText(r.blocked)}</td><td className={td}>{r.sprint ?? "-"}</td>
                      {hasAssignee && <td className={td}>{r.assignee ?? "-"}</td>}
                    </tr>
                  );
                })}
              </Table>
            </>
  );
}

/** Side panel listing the issues behind one figure. Esc closes, Tab stays inside, focus returns to the opener. */
export default function DrillPanel({ target, query, jiraBaseUrl, onClose }: { target: DrillTarget; query: string; jiraBaseUrl: string | null; onClose: () => void }) {
  // The page belongs to one (figure, filters) pair: changing either starts again at page 1.
  const scope = drillUrl(target, query, 1);
  const [paged, setPaged] = useState<{ scope: string; page: number }>({ scope, page: 1 });
  const page = paged.scope === scope ? paged.page : 1;
  const url = drillUrl(target, query, page);
  const [done, setDone] = useState<{ url: string; result: Load<DrillPage> } | null>(null);
  const [nonce, setNonce] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(url, { cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string } & Partial<DrillPage>;
        if (cancelled) return;
        if (!res.ok || body.success === false) setDone({ url, result: { status: "error", notFound: res.status === 404, message: body.message ?? "Could not load these issues." } });
        else setDone({ url, result: { status: "ok", data: { rows: body.rows ?? [], total: body.total ?? 0, page: body.page ?? page, pageSize: body.pageSize ?? DEFAULT_PAGE_SIZE, pageCount: body.pageCount ?? 0 } } });
      })
      .catch(() => { if (!cancelled) setDone({ url, result: { status: "error", notFound: false, message: "Network error. Please try again." } }); });
    return () => { cancelled = true; };
  }, [url, nonce, page]);
  const state: Load<DrillPage> = done?.url === url ? done.result : { status: "loading" };

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
      if (e.key !== "Tab" || !ref.current) return;
      const f = ref.current.querySelectorAll<HTMLElement>("a[href],button:not([disabled])");
      if (f.length === 0) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); opener?.focus?.(); };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="drill-title" className="flex h-full w-full max-w-5xl flex-col bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 id="drill-title" className="text-base font-semibold text-slate-900">{target.label}</h2>
            <p className="text-xs text-slate-500">Active issues behind this figure, within the current filters.</p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} className={`rounded-lg border border-slate-300 px-3 py-1 text-sm text-slate-700 hover:bg-slate-50 ${focusRing}`}>Close</button>
        </div>
        <div className="flex-1 overflow-auto p-4">
          {state.status === "loading" && <div role="status" className="space-y-2" aria-label="Loading issues">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="h-6 animate-pulse rounded bg-slate-100" />)}</div>}
          {state.status === "error" && (
            <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
              {state.message}
              <button type="button" onClick={() => { setDone(null); setNonce((n) => n + 1); }} className={`ml-3 rounded border border-red-300 px-2 py-0.5 ${focusRing}`}>Retry</button>
            </div>
          )}
          {state.status === "ok" && <DrillResults data={state.data} label={target.label} jiraBaseUrl={jiraBaseUrl} onPage={(p) => setPaged({ scope, page: Math.max(1, p) })} />}
        </div>
      </div>
    </div>
  );
}
