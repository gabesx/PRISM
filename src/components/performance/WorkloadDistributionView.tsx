"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import DistFilters, { type FilterDef } from "@/components/performance/workload/DistFilters";
import DrillPanel from "@/components/performance/workload/DrillPanel";
import { Aging, BlockedSection, Concentration, DistributionChart, HeatmapPlaceholder, People, SquadTable, SummaryCards, Trend } from "@/components/performance/workload/DistSections";
import { buildFilterQuery, readFilterValues } from "@/lib/workload/params";
import { card, FILTER_KEYS, when, type DistributionView, type DrillTarget, type FilterKey, type Load } from "@/components/performance/workload/distShared";

type Payload = { view: DistributionView; capabilities: { individual: boolean } };

const LABELS: Record<FilterKey, string> = { squad: "Squad", project: "Project", sprint: "Sprint", priority: "Priority", status: "Status", type: "Work category", engineer: "Engineer" };

export default function WorkloadDistributionView({ jiraBaseUrl = null }: { jiraBaseUrl?: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [drill, setDrill] = useState<DrillTarget | null>(null);
  const [nonce, setNonce] = useState(0);
  const [done, setDone] = useState<{ key: string; result: Load<Payload> } | null>(null);

  const values = useMemo(() => {
    return readFilterValues(params);
  }, [params]);
  const start = params.get("start") ?? "";
  const end = params.get("end") ?? "";

  // Query sent to the API: the filters plus the period only when it is complete (a half-set period would be rejected).
  const query = useMemo(() => {
    return buildFilterQuery(values);
  }, [values]);
  const period = start && end ? `start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}` : "";
  const url = `/api/performance/workload/distribution?${[query, period].filter(Boolean).join("&")}`;
  const key = `${url}#${nonce}`;

  useEffect(() => {
    let cancelled = false;
    fetch(url, { cache: "no-store" })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string } & Partial<Payload>;
        if (cancelled) return;
        if (!res.ok || body.success === false || !body.view) setDone({ key, result: { status: "error", notFound: res.status === 404, message: body.message ?? "Could not load the workload distribution." } });
        else setDone({ key, result: { status: "ok", data: { view: body.view, capabilities: body.capabilities ?? { individual: false } } } });
      })
      .catch(() => { if (!cancelled) setDone({ key, result: { status: "error", notFound: false, message: "Network error. Please try again." } }); });
    return () => { cancelled = true; };
  }, [url, key]);
  const state: Load<Payload> = done?.key === key ? done.result : { status: "loading" };

  const update = useCallback((mutate: (p: URLSearchParams) => void) => {
    const p = new URLSearchParams(params.toString());
    mutate(p);
    router.replace(`${pathname}?${p.toString()}`, { scroll: false });
  }, [params, pathname, router]);

  const onFilter = (k: FilterKey, v: string[]) => update((p) => { p.delete(k); for (const x of v) p.append(k, x); });
  const onPeriod = (s: string, e: string) => update((p) => { if (s) p.set("start", s); else p.delete("start"); if (e) p.set("end", e); else p.delete("end"); });
  const onReset = () => update((p) => { for (const k of [...FILTER_KEYS, "start", "end"]) p.delete(k); });
  const closeDrill = useCallback(() => setDrill(null), []);

  const view = state.status === "ok" ? state.data.view : null;
  const defs: FilterDef[] = view
    ? [
        { key: "squad", label: LABELS.squad, options: view.options.squad.map((v) => ({ value: v, label: v })) },
        { key: "project", label: LABELS.project, options: view.options.project.map((v) => ({ value: v, label: v })) },
        { key: "sprint", label: LABELS.sprint, options: view.options.sprint.map((v) => ({ value: v, label: v })) },
        { key: "priority", label: LABELS.priority, options: view.options.priority.map((v) => ({ value: v, label: v })) },
        { key: "status", label: LABELS.status, options: view.options.status.map((v) => ({ value: v, label: v })) },
        { key: "type", label: LABELS.type, options: view.options.type.map((v) => ({ value: v, label: v })) },
        ...(view.options.engineer ? [{ key: "engineer" as const, label: LABELS.engineer, options: view.options.engineer.map((e) => ({ value: String(e.id), label: e.name })) }] : []),
      ]
    : [];

  return (
    <div className="space-y-4">
      <header className="relative space-y-2">
        <p className="text-sm text-slate-600">Counts and story points describe assigned work, not effort or utilisation.</p>
        {view && (
          <div className="space-y-2 text-xs text-slate-500">
            <p>Jira data through {when(view.dataThrough)} · generated {when(view.generatedAt)}</p>
            {view.restricted && <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">This view covers only people your access allows.</p>}
            {view.truncated && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">Too much work to load at once: figures are truncated and may be understated.</p>}
            {view.report.warnings.length > 0 && (
              <ul role="status" className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                {view.report.warnings.map((w) => <li key={w.code}>{w.message}{w.count !== undefined ? ` (${w.count})` : ""}</li>)}
              </ul>
            )}
          </div>
        )}
        <DistFilters defs={defs} values={values} start={start} end={end} onFilter={onFilter} onPeriod={onPeriod} onReset={onReset} />
        {start && !end || !start && end ? <p className="text-xs text-slate-500">Set both dates to show capacity.</p> : null}
      </header>

      {state.status === "loading" && (
        <div role="status" aria-label="Loading workload distribution" className="space-y-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl bg-slate-100" />)}</div>
          <div className="h-64 animate-pulse rounded-xl bg-slate-100" />
        </div>
      )}
      {state.status === "error" && (
        state.notFound && /switched off/i.test(state.message)
          ? <p role="status" className={`${card} text-sm text-slate-600`}>Workload distribution is switched off. An administrator can turn on capacity planning.</p>
          : (
            <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
              {state.message}
              <button type="button" onClick={() => { setDone(null); setNonce((n) => n + 1); }} className="ml-3 rounded border border-red-300 px-2 py-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">Retry</button>
            </div>
          )
      )}

      {view && (view.report.active.issues === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-600">No active work matches these filters.</div>
      ) : (
        <>
          <SummaryCards report={view.report} onDrill={setDrill} />
          <SquadTable view={view} onDrill={setDrill} />
          <DistributionChart report={view.report} onDrill={setDrill} />
          <HeatmapPlaceholder />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Concentration report={view.report} />
            <Aging report={view.report} onDrill={setDrill} />
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <BlockedSection report={view.report} onDrill={setDrill} />
            <Trend report={view.report} />
          </div>
          {view.people && <People people={view.people} />}
        </>
      ))}

      {drill && <DrillPanel target={drill} query={query} jiraBaseUrl={jiraBaseUrl} onClose={closeDrill} />}
    </div>
  );
}
