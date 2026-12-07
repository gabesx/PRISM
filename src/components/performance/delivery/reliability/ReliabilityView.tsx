"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import RiskPanel from "./RiskPanel";
import RulesPanel from "./RulesPanel";
import { FlowSection, FreshnessSection, IncidentSection, TimelineSection, TrendChart, UnavailableBanners } from "./Sections";
import { api, BTN, CARD, defaultPeriod, periodValid, SELECT, type Payload } from "./shared";

type Load = { status: "loading" } | { status: "off" } | { status: "error"; message: string } | { status: "ok"; data: Payload };
const DATE = "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500";

export default function ReliabilityView() {
  const [period, setPeriod] = useState(() => defaultPeriod(new Date()));
  const [repo, setRepo] = useState("");
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const seq = useRef(0);
  const valid = periodValid(period.from, period.to);

  const run = useCallback(async () => {
    if (!periodValid(period.from, period.to)) return;
    const mine = ++seq.current;
    setLoad({ status: "loading" });
    const q = new URLSearchParams({ from: period.from, to: period.to });
    if (repo) q.set("repositoryId", repo);
    const r = await api<Payload>(`/api/performance/delivery/reliability?${q.toString()}`);
    if (mine !== seq.current) return;
    if (r.ok) setLoad({ status: "ok", data: r.data });
    else if (r.status === 404 && /switched off/i.test(r.message)) setLoad({ status: "off" });
    else setLoad({ status: "error", message: r.message });
  }, [period.from, period.to, repo]);
  useEffect(() => { const t = setTimeout(() => void run(), 0); return () => clearTimeout(t); }, [run]);

  const data = load.status === "ok" ? load.data : null;
  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Delivery reliability</h1>
        <p className="mt-1 text-sm text-slate-500">How changes flow from issue to production, how often deployments fail and how fast incidents recover. Figures are shown only where evidence supports them; anything else is Unknown. Nothing here explains a cause or rates a person or team.</p>
      </header>

      <section aria-label="Filters" className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-slate-500">From<input type="date" className={`${DATE} mt-0.5 block`} value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} /></label>
        <label className="text-xs text-slate-500">To<input type="date" className={`${DATE} mt-0.5 block`} value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} /></label>
        <label className="text-xs text-slate-500">Repository
          <select className={`${SELECT} mt-0.5 block`} value={repo} onChange={(e) => setRepo(e.target.value)}>
            <option value="">All visible repositories</option>
            {(data?.repositories ?? []).map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => void run()} className={BTN} disabled={!valid}>Reload</button>
        {!valid && <p role="alert" className="text-xs text-red-700">Choose a valid period of at most 366 days.</p>}
      </section>

      {load.status === "loading" && <div aria-busy="true" aria-live="polite" className="space-y-3"><span className="sr-only">Loading delivery reliability…</span><div className="h-24 animate-pulse rounded-xl bg-slate-100" /><div className="h-40 animate-pulse rounded-xl bg-slate-100" /></div>}
      {load.status === "off" && <div role="status" className={`${CARD} text-sm text-slate-600`}>Delivery reliability is switched off. An administrator can turn it on in Settings.</div>}
      {load.status === "error" && <div role="alert" className={`${CARD} space-y-3`}><p className="text-sm text-red-700">{load.message} This does not mean everything is fine.</p><button type="button" onClick={() => void run()} className={BTN}>Try again</button></div>}

      {data && (
        <>
          <UnavailableBanners data={data} />
          <FlowSection data={data} />
          <section className={`${CARD} space-y-5`} aria-labelledby="trend-h">
            <h2 id="trend-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Reliability trends</h2>
            <p className="text-sm text-slate-600">Change failure rate = production deployments that failed or have a qualifying incident link, divided by production deployments with a terminal status. Weeks without enough evidence are Unknown, not zero.</p>
            <TrendChart data={data} metric="cfr" />
            <TrendChart data={data} metric="recovery" />
          </section>
          <TimelineSection data={data} />
          <IncidentSection data={data} />
          <FreshnessSection data={data} />
          <RiskPanel data={data} reload={() => void run()} />
          <RulesPanel rules={data.rules} canConfigure={data.capabilities.configure} onSaved={() => void run()} />
        </>
      )}
    </div>
  );
}
