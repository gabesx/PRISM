"use client";

import { useCallback, useEffect, useState } from "react";
import CoverageSection from "./CoverageSection";
import EnvironmentsSection from "./EnvironmentsSection";
import IncidentsSection from "./IncidentsSection";
import IngestionSection from "./IngestionSection";
import MatrixSection from "./MatrixSection";
import RepositoriesSection from "./RepositoriesSection";
import { api, type ApiResult, type SourcesPayload } from "./shared";

const SOURCES = "/api/performance/delivery/sources";
const PAGE_SIZE = 25;

export default function SourcesView() {
  const [data, setData] = useState<SourcesPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [nonce, setNonce] = useState(0);
  const today = new Date().toISOString().slice(0, 10);

  useEffect(() => { const t = setTimeout(() => { setQ(search.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  useEffect(() => {
    let cancelled = false;
    api<SourcesPayload>(`${SOURCES}?page=${page}&pageSize=${PAGE_SIZE}${q ? `&q=${encodeURIComponent(q)}` : ""}`).then((r) => {
      if (cancelled) return;
      if (r.ok) { setData(r.data); setErr(null); } else setErr(r.message);
    });
    return () => { cancelled = true; };
  }, [page, q, nonce]);

  const refetch = useCallback(() => setNonce((n) => n + 1), []);
  const write = useCallback(async (method: "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<ApiResult<unknown>> => {
    const r = await api<unknown>(url, { method, body });
    if (r.ok || r.status === 409) refetch();
    return r;
  }, [refetch]);

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Delivery Sources</h1>
        <p className="text-sm text-slate-600">Where delivery data comes from, who owns each repository, and what has actually been fetched. Missing data is shown as Unknown, never as zero.</p>
      </header>
      {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{err} <button type="button" className="underline" onClick={refetch}>Retry</button></p>}
      {!data && !err && <p className="text-sm text-slate-500" role="status">Loading…</p>}
      {data && (
        <>
          <MatrixSection matrix={data.matrix} />
          <RepositoriesSection repos={data.repositories} total={data.total} page={data.page} pageSize={data.pageSize} unmapped={data.totals.unmappedRepositories} visible={data.totals.visibleRepositories} squads={data.squads} canConfigure={data.canConfigure} today={today} write={write} search={search} onSearch={setSearch} onPage={setPage} />
          <CoverageSection repos={data.repositories} sourceCoverage={data.sourceCoverage} />
          <EnvironmentsSection key={JSON.stringify(data.environments.config)} saved={data.environments.config} seen={data.environments.seen} truncated={data.environments.seenTruncated} canConfigure={data.canConfigure} onSaved={refetch} />
          <IngestionSection repos={data.repositories} enabled={data.ingestion.enabled} canIngest={data.ingestion.canIngest} today={today} />
          <IncidentsSection canConfigure={data.canConfigure} />
        </>
      )}
    </div>
  );
}
