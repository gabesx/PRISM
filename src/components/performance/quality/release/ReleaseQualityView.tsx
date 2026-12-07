"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ComparisonPanel from "./ComparisonPanel";
import ReadinessPanel from "./ReadinessPanel";
import RiskPanel from "./RiskPanel";
import RulesPanel from "./RulesPanel";
import SnapshotsPanel from "./SnapshotsPanel";
import { api, BTN, CARD, releaseLabel, SELECT, type Payload, type RuleRow } from "./shared";

type Load = { status: "loading" } | { status: "off" } | { status: "notfound" } | { status: "error"; message: string } | { status: "ok"; data: Payload };

export default function ReleaseQualityView({ initialRelease = "" }: { initialRelease?: string }) {
  const [release, setRelease] = useState(initialRelease);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const seq = useRef(0);

  const run = useCallback(async () => {
    const mine = ++seq.current;
    setLoad({ status: "loading" });
    const r = await api<Payload>(`/api/performance/quality/release${release ? `?release=${release}` : ""}`);
    if (mine !== seq.current) return;
    if (r.ok) setLoad({ status: "ok", data: r.data });
    else if (r.status === 404 && /switched off/i.test(r.message)) setLoad({ status: "off" });
    else if (r.status === 404) setLoad({ status: "notfound" });
    else setLoad({ status: "error", message: r.message });
  }, [release]);
  useEffect(() => { const t = setTimeout(() => void run(), 0); return () => clearTimeout(t); }, [run]);

  const data = load.status === "ok" ? load.data : null;
  const sel = data?.selected ?? null;
  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Release quality</h1>
        <p className="mt-1 text-sm text-slate-500">Release readiness extended with quality evidence: requirement coverage, test execution, defect classification and escape history. Everything is advisory; nothing here approves or rejects a release, and no figure explains a cause. Missing evidence is shown as Unknown.</p>
      </header>

      <section aria-label="Release" className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-slate-500">Release
          <select className={`${SELECT} mt-0.5 block max-w-full`} value={release} onChange={(e) => setRelease(e.target.value)}>
            <option value="">Choose a release</option>
            {(data?.options ?? []).map((o) => <option key={o.versionId} value={o.versionId}>{releaseLabel(o)}</option>)}
            {release && data && !data.options.some((o) => String(o.versionId) === release) && sel && <option value={release}>{sel.version.projectKey} · {sel.version.name}</option>}
          </select>
        </label>
        <button type="button" onClick={() => void run()} className={BTN}>Reload</button>
      </section>

      {load.status === "loading" && <div aria-busy="true" aria-live="polite" className="space-y-3"><span className="sr-only">Loading release quality…</span><div className="h-24 animate-pulse rounded-xl bg-slate-100" /><div className="h-40 animate-pulse rounded-xl bg-slate-100" /></div>}
      {load.status === "off" && <div role="status" className={`${CARD} text-sm text-slate-600`}>Release quality is switched off. An administrator can turn it on in Settings.</div>}
      {load.status === "notfound" && <div role="alert" className={`${CARD} text-sm text-slate-700`}>This release was not found. Choose another release.</div>}
      {load.status === "error" && <div role="alert" className={`${CARD} space-y-3`}><p className="text-sm text-red-700">{load.message} This does not mean everything is fine.</p><button type="button" onClick={() => void run()} className={BTN}>Try again</button></div>}

      {data && !sel && (data.options.length === 0
        ? <div role="status" className={`${CARD} text-sm text-slate-600`}>There are no releases in your view yet. Releases appear here once Jira versions with issues you can see have been synced.</div>
        : <div role="status" className={`${CARD} text-sm text-slate-600`}>Choose a release to see its readiness, quality trend and risks.</div>)}

      {data && sel && (
        <>
          <p className="text-sm text-slate-600"><strong className="text-slate-900">{sel.version.projectKey} · {sel.version.name}</strong> · {sel.version.released ? "released in Jira" : "not released in Jira"}. A Jira released flag is not proof of a deployment.</p>
          <ReadinessPanel data={sel} />
          <ComparisonPanel data={sel} />
          <RiskPanel data={sel} restricted={data.restricted} canManage={data.capabilities.manage} canHistory={data.capabilities.evidence && !data.restricted} reload={() => void run()} />
          <SnapshotsPanel releaseId={sel.version.versionId} canSave={data.capabilities.snapshot} restricted={data.restricted} />
          <RulesPanel rules={sel.rules as RuleRow[]} canConfigure={data.capabilities.configure} onSaved={() => void run()} />
        </>
      )}
    </div>
  );
}
