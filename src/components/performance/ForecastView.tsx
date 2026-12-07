"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ForecastResponse } from "@/lib/forecast/run";
import type { RestoredScenario, ScenarioOp } from "@/lib/forecast/scenario";
import { isYmd } from "@/lib/capacity/calc";
import ScenarioBuilder, { type Carry } from "@/components/performance/forecast/ScenarioBuilder";
import { Assumptions, CapacityChart, Card, card, Comparison, GapCard, Headline, History, InsufficientData, Risks, Timeline } from "@/components/performance/forecast/ResultSections";
import { forecastCsv } from "@/components/performance/forecast/format";

type Options = { squads: string[]; capabilities: { saveScenario: boolean; individual: boolean }; restricted: boolean };
type Sprint = { id: number; name: string; state: string; start: string; end: string };
type Load<T> = { status: "loading" } | { status: "error"; message: string; off: boolean } | { status: "ok"; data: T };
type Req = { squad: string; sprintId: number | null; start: string; end: string; demand: string; asOf: string };

async function call<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; message: string; off: boolean }> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.success === false) return { ok: false, message: body.message ?? "Could not load this.", off: res.status === 404 && /switched off/i.test(String(body.message ?? "")) };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, message: "Network error. Please try again.", off: false };
  }
}

/** The result is stored with the key it answers, so a different key simply reads as loading (no setState in the effect body). */
function useRemote<T>(key: string | null, run: () => ReturnType<typeof call<T>>, nonce: number): Load<T> {
  const [done, setDone] = useState<{ key: string; result: Load<T> } | null>(null);
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    void run().then((r) => { if (!cancelled) setDone({ key, result: r.ok ? { status: "ok", data: r.data } : { status: "error", message: r.message, off: r.off } }); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `run` is derived from `key`; nonce forces a retry
  }, [key, nonce]);
  return key !== null && done?.key === key ? done.result : { status: "loading" };
}

const input = "w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-600";
const btn = "rounded-lg border px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 disabled:opacity-50";

function Skeleton() {
  return (
    <div className="space-y-3" role="status" aria-label="Loading forecast">
      {[0, 1, 2].map((i) => <div key={i} className="h-32 animate-pulse rounded-xl bg-slate-100" />)}
    </div>
  );
}

function body(r: Req, ops?: ScenarioOp[]): Record<string, unknown> {
  const demand = r.demand.trim() === "" ? undefined : Number(r.demand);
  return {
    squad: r.squad,
    ...(r.sprintId !== null ? { sprintId: r.sprintId } : { start: r.start || undefined, end: r.end || undefined }),
    ...(demand !== undefined && Number.isFinite(demand) ? { demandPoints: demand } : {}),
    ...(r.asOf ? { asOf: r.asOf } : {}),
    ...(ops ? { ops } : {}),
  };
}

function ForecastInner() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [nonce, setNonce] = useState(0);
  const [draft, setDraft] = useState<Partial<Req> | null>(null);
  const [ops, setOps] = useState<ScenarioOp[]>([]);
  const [scenario, setScenario] = useState<{ key: string; result: { ok: true; forecast: ForecastResponse } | { ok: false; message: string } } | null>(null);
  const [running, setRunning] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const opts = useRemote<Options>("options", () => call<Options>("/api/performance/forecast"), nonce);
  const squads = opts.status === "ok" ? opts.data.squads : [];
  const qSquad = params.get("squad") ?? "";
  const squad = squads.includes(qSquad) ? qSquad : (squads[0] ?? "");
  const sprintRaw = Number(params.get("sprint"));
  const committed: Req = {
    squad,
    sprintId: Number.isInteger(sprintRaw) && sprintRaw > 0 ? sprintRaw : null,
    start: isYmd(params.get("start") ?? "") ? (params.get("start") as string) : "",
    end: isYmd(params.get("end") ?? "") ? (params.get("end") as string) : "",
    demand: params.get("demand") ?? "",
    asOf: isYmd(params.get("asOf") ?? "") ? (params.get("asOf") as string) : "",
  };
  const shown: Req = { ...committed, ...draft };
  const hasTarget = committed.sprintId !== null || (committed.start !== "" && committed.end !== "");
  const reqKey = squad && hasTarget ? JSON.stringify(committed) : null;

  const periods = useRemote<{ sprints: Sprint[] }>(squad ? `periods:${squad}` : null, () => call<{ sprints: Sprint[] }>(`/api/performance/capacity/periods?squad=${encodeURIComponent(squad)}`), nonce);
  const sprints = useMemo(() => (periods.status === "ok" ? periods.data.sprints.filter((s) => s.state !== "closed") : []), [periods]);

  const fc = useRemote<{ forecast: ForecastResponse }>(reqKey, () => call<{ forecast: ForecastResponse }>("/api/performance/forecast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body(committed)) }), nonce);

  const commit = useCallback((next: Req) => {
    const p = new URLSearchParams();
    if (next.squad) p.set("squad", next.squad);
    if (next.sprintId !== null) p.set("sprint", String(next.sprintId));
    else { if (next.start) p.set("start", next.start); if (next.end) p.set("end", next.end); }
    if (next.demand.trim()) p.set("demand", next.demand.trim());
    if (next.asOf) p.set("asOf", next.asOf);
    setDraft(null);
    setOps([]);
    setScenario(null);
    router.replace(`${pathname}?${p.toString()}`, { scroll: false });
  }, [pathname, router]);

  /** Loading a saved scenario puts its operations AND (when it has one) its target back in the page state. */
  const [carry, setCarry] = useState<Carry>({ names: {}, msg: null });
  const restore = (r: RestoredScenario, c: Carry) => {
    setCarry(c);
    if (r.target) commit({ ...r.target });
    setOps(r.ops);
    setScenario(null);
  };

  const runScenario = async () => {
    setRunning(true);
    const key = JSON.stringify([reqKey, ops]);
    const r = await call<{ forecast: ForecastResponse }>("/api/performance/forecast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body(committed, ops)) });
    setScenario({ key, result: r.ok ? { ok: true, forecast: r.data.forecast } : { ok: false, message: r.message } });
    setRunning(false);
  };
  const scenarioNow = scenario && scenario.key === JSON.stringify([reqKey, ops]) ? scenario.result : null;
  // A result that no longer matches the ops in the builder is stale: it is kept out of view until the scenario is run again.
  const scenarioForecast = scenarioNow && scenarioNow.ok ? scenarioNow.forecast : null;

  const copyLink = async () => {
    try { await navigator.clipboard.writeText(window.location.href); setCopied("Link copied."); } catch { setCopied("Could not copy. Copy the address from the browser bar."); }
  };
  const download = (f: ForecastResponse) => {
    const url = URL.createObjectURL(new Blob([forecastCsv(f)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `forecast-${f.squad.replace(/[^A-Za-z0-9_-]+/g, "_")}-${f.asOf}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const header = (
    <header>
      <h1 className="text-xl font-semibold text-slate-900">Forecast</h1>
      <p className="text-sm text-slate-500">Will a squad&apos;s planned demand fit its capacity? A forecast in story points from observed past throughput. It never turns story points into hours or days.</p>
    </header>
  );

  if (opts.status === "loading") return <div className="mx-auto max-w-6xl space-y-4 p-4">{header}<Skeleton /></div>;
  if (opts.status === "error") {
    return (
      <div className="mx-auto max-w-6xl space-y-4 p-4">
        {header}
        {opts.off ? <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700" role="status">Forecasting is switched off. An administrator can turn it on in Settings.</p> : (
          <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{opts.message} <button type="button" className={`${btn} ml-2 border-red-300 bg-white`} onClick={() => setNonce((n) => n + 1)}>Retry</button></div>
        )}
      </div>
    );
  }
  if (squads.length === 0) {
    return <div className="mx-auto max-w-6xl space-y-4 p-4">{header}<div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-600">No squads are available to forecast. Squads appear once people are assigned to them in Capacity.</div></div>;
  }

  const f = fc.status === "ok" ? fc.data.forecast : null;
  const base = f?.baseline ?? null;
  const caps = opts.data.capabilities;
  const todayHint = shown.asOf || "today (the date of the run)";
  const sprintMode = shown.sprintId !== null;
  const canSubmit = !!shown.squad && (sprintMode || (isYmd(shown.start) && isYmd(shown.end) && shown.end >= shown.start));
  const saveTarget: Record<string, unknown> = { sprintId: committed.sprintId, start: committed.start || null, end: committed.end || null, demandPoints: committed.demand.trim() && Number.isFinite(Number(committed.demand)) ? Number(committed.demand) : null, asOf: committed.asOf || null };

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      {header}
      {opts.data.restricted && <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">Showing only the people in your performance visibility. Totals exclude everyone else.</p>}

      <form className={`${card} grid gap-3 sm:grid-cols-2 lg:grid-cols-4`} aria-label="Forecast target" onSubmit={(e) => { e.preventDefault(); if (canSubmit) commit(shown); }}>
        <label className="block text-xs font-medium text-slate-600">Squad
          <select className={`${input} mt-1`} value={shown.squad} onChange={(e) => setDraft({ ...shown, squad: e.target.value, sprintId: null })}>
            {squads.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        <label className="block text-xs font-medium text-slate-600">Target sprint (active or future)
          <select className={`${input} mt-1`} value={shown.sprintId ?? ""} onChange={(e) => setDraft({ ...shown, sprintId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Custom period</option>
            {sprints.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.state}, {s.start} to {s.end})</option>)}
          </select>
          {periods.status === "error" && <span className="mt-0.5 block font-normal text-amber-800">Sprint list unavailable: {periods.message} Use a custom period.</span>}
          {periods.status === "ok" && sprints.length === 0 && <span className="mt-0.5 block font-normal text-slate-500">No active or future sprints with dates. Use a custom period.</span>}
        </label>
        {!sprintMode && (
          <>
            <label className="block text-xs font-medium text-slate-600">Start<input type="date" className={`${input} mt-1`} value={shown.start} onChange={(e) => setDraft({ ...shown, start: e.target.value })} /></label>
            <label className="block text-xs font-medium text-slate-600">End<input type="date" className={`${input} mt-1`} value={shown.end} onChange={(e) => setDraft({ ...shown, end: e.target.value })} /></label>
          </>
        )}
        <label className="block text-xs font-medium text-slate-600">{sprintMode ? "Planned demand override (story points, optional)" : "Planned demand (story points)"}
          <input className={`${input} mt-1`} inputMode="decimal" value={shown.demand} onChange={(e) => setDraft({ ...shown, demand: e.target.value })} />
          {sprintMode && <span className="mt-0.5 block font-normal text-slate-500">Empty: uses the sprint&apos;s not-yet-delivered points.</span>}
        </label>
        <label className="block text-xs font-medium text-slate-600">As of (optional)
          <input type="date" className={`${input} mt-1`} value={shown.asOf} onChange={(e) => setDraft({ ...shown, asOf: e.target.value })} />
        </label>
        <div className="flex items-end"><button type="submit" disabled={!canSubmit} className={`${btn} border-slate-800 bg-slate-800 text-white hover:bg-slate-700`}>Run forecast</button></div>
      </form>

      <p className="text-sm text-slate-600">
        As of: <b>{f ? f.asOf : todayHint}</b>. A forecast is reproducible for the same as-of date and the same data: set an as-of date to re-run it later and compare like with like.
      </p>

      {!hasTarget && <p className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-600">Choose a target sprint, or a custom period with its planned demand, then Run forecast.</p>}

      <div aria-live="polite">
        {fc.status === "loading" && hasTarget && <Skeleton />}
        {fc.status === "error" && (
          <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {fc.off ? "Forecasting is switched off. An administrator can turn it on in Settings." : fc.message}
            {!fc.off && <button type="button" className={`${btn} ml-2 border-red-300 bg-white`} onClick={() => setNonce((n) => n + 1)}>Retry</button>}
          </div>
        )}
      </div>

      {f && (
        <>
          {f.restricted && <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">Limited to the people you may see.</p>}
          {f.suppressed && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">This squad is too small to show without identifying individuals, so the forecast is suppressed.</p>}
          {f.message && <p className={`rounded-lg border px-3 py-2 text-sm ${base ? "border-slate-200 bg-slate-50 text-slate-700" : "border-amber-300 bg-amber-50 text-amber-900"}`} role="status">{f.message}</p>}
          {f.target?.demandNote && <p className="text-sm text-slate-600">{f.target.demandNote}</p>}

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={`${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`} onClick={() => void copyLink()}>Copy link</button>
            <button type="button" className={`${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`} onClick={() => download(f)}>Download CSV</button>
            <span aria-live="polite" className="text-xs text-slate-500">{copied}</span>
            <span className="text-xs text-slate-500">Generated {new Date(f.generatedAt).toLocaleString("en-GB")}</span>
          </div>

          {base && base.status === "insufficient_data" && <InsufficientData result={base} label="Baseline" />}
          {base && base.status === "ok" && (
            <>
              <Headline result={base} />
              <div className="grid gap-4 lg:grid-cols-2">
                <CapacityChart result={base} />
                <div className="space-y-4"><Timeline result={base} target={f.target} /><GapCard result={base} /></div>
              </div>
              <Risks result={base} />
            </>
          )}
          {base && <Assumptions result={base} />}
          {(base || f.history.length > 0) && <History f={f} />}

          <ScenarioBuilder
            squad={f.squad}
            ops={ops}
            setOps={setOps}
            canSave={caps.saveScenario}
            targetForSave={saveTarget}
            onRestore={restore}
            initial={carry}
            running={running}
            runError={scenarioNow && !scenarioNow.ok ? scenarioNow.message : null}
            hasResult={scenarioNow !== null}
            onRun={() => void runScenario()}
            onReset={() => { setOps([]); setScenario(null); }}
          />
          <div aria-live="polite">
            {scenarioForecast && <Comparison base={base} scen={scenarioForecast.scenario} />}
            {scenarioForecast && !scenarioForecast.scenario && <Card title="Scenario"><p className="text-sm text-slate-600">{scenarioForecast.message ?? "The scenario produced no result."}</p></Card>}
          </div>
        </>
      )}
    </div>
  );
}

export default function ForecastView() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-6xl p-4"><Skeleton /></div>}>
      <ForecastInner />
    </Suspense>
  );
}
