"use client";

import { useCallback, useEffect, useState } from "react";
import ClassificationSection from "./ClassificationSection";
import CoverageSection from "./CoverageSection";
import IngestionSection from "./IngestionSection";
import MappingsSection from "./MappingsSection";
import MatrixSection from "./MatrixSection";
import { api, type ApiResult, type MappingKind, type SourcesPayload } from "./shared";

const SOURCES = "/api/performance/quality/sources";
const MAPPINGS = `${SOURCES}/mappings`;
const INGEST = "/api/performance/quality/ingest";

export default function SourcesView() {
  const [data, setData] = useState<SourcesPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api<SourcesPayload>(SOURCES).then((r) => {
      if (cancelled) return;
      if (r.ok) { setData(r.data); setErr(null); } else setErr(r.message);
    });
    return () => { cancelled = true; };
  }, [nonce]);
  const refetch = useCallback(() => setNonce((n) => n + 1), []);

  const writeMapping = useCallback(async (method: "POST" | "DELETE", body: { kind: MappingKind; value: string }): Promise<ApiResult<unknown>> => {
    const r = await api<unknown>(MAPPINGS, { method, body });
    if (r.ok || r.status === 409 || r.status === 404) refetch();
    return r;
  }, [refetch]);
  const start = useCallback(async (body: unknown): Promise<ApiResult<unknown>> => {
    const r = await api<unknown>(INGEST, { method: "POST", body });
    refetch();
    return r;
  }, [refetch]);
  const act = useCallback(async (id: number, action: "pause" | "stop" | "resume") => {
    setActionMsg(null);
    const r = await api<unknown>(INGEST, { method: "PATCH", body: { id, action } });
    if (!r.ok) setActionMsg(r.message);
    refetch();
  }, [refetch]);

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Quality Sources</h1>
        <p className="text-sm text-slate-600">What each Jira name means for quality, what evidence has been derived, and how complete it is. Missing data is shown as Unknown or Unavailable, never as zero.</p>
      </header>
      {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err} <button type="button" className="underline" onClick={refetch}>Retry</button></p>}
      {!data && !err && <p className="text-sm text-slate-500" role="status">Loading…</p>}
      {data && (
        <>
          <MatrixSection capabilities={data.capabilities} />
          {data.classification && <ClassificationSection view={data.classification} />}
          <MappingsSection mappings={data.mappings} seen={data.seen} seenRestricted={data.seenRestricted} canConfigure={data.canConfigure} gaps={data.gaps} mappingSources={data.mappingSources} org={data.org} conflicts={data.conflicts} write={writeMapping} />
          <CoverageSection rows={data.coverage} />
          <IngestionSection runs={data.runs} enabled={data.ingestion.enabled} canIngest={data.ingestion.canIngest} onSubmit={start} onAction={(id, a) => void act(id, a)} actionMsg={actionMsg} />
        </>
      )}
    </div>
  );
}
