"use client";

import { useEffect, useState } from "react";
import type { SyncRunPage } from "@/lib/prism/sync/runs";
import { requestJson } from "../api";
import { SETTINGS_BUTTON_CLASS } from "../SettingsUi";
import { when } from "./when";

const KIND: Record<string, string> = { backfill: "First synchronisation", incremental: "Recent changes", sweep: "Full check" };
const STATUS: Record<string, string> = { running: "Running", ok: "Finished", partial: "Continues later", paused: "Waiting for GitHub", failed: "Failed" };

const read = (beforeId?: number) => requestJson<SyncRunPage>(`/api/prism/sync/runs${beforeId ? `?beforeId=${beforeId}` : ""}`, { fallback: "The recent runs could not be read." });

/** The history of synchronisation passes, newest first. `version` changes when something was done on the page, and the list is read again. */
export default function SyncRuns({ version }: { version: number }) {
  const [data, setData] = useState<SyncRunPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void read().then((r) => {
      if (!live) return;
      setError(r.ok ? null : r.message);
      if (r.ok) setData(r.data);
    });
    return () => {
      live = false;
    };
  }, [version]);

  async function older(beforeId: number) {
    setBusy(true);
    const r = await read(beforeId);
    setError(r.ok ? null : r.message);
    if (r.ok) setData((d) => ({ runs: [...(d?.runs ?? []), ...r.data.runs.filter((x) => !d?.runs.some((y) => y.id === x.id))], nextBeforeId: r.data.nextBeforeId }));
    setBusy(false);
  }

  const next = data?.nextBeforeId ?? null;
  return (
    <div className="mt-5 border-t border-slate-100 pt-4">
      <h3 className="text-sm font-semibold text-slate-800">Recent runs</h3>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      {data === null ? (
        !error && <p className="mt-2 text-sm text-slate-500">Loading…</p>
      ) : data.runs.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">No synchronisation has run in the last 30 days.</p>
      ) : (
        <div className="mt-2 overflow-x-auto focus-visible:outline-2 focus-visible:outline-indigo-600" role="region" aria-label="Recent runs" tabIndex={0}>
          <table className="w-full text-sm">
            <caption className="sr-only">Recent synchronisation runs</caption>
            <thead className="text-left text-slate-500">
              <tr>
                {["Started", "Repository", "Kind", "Result", "Pull requests", "Requests to GitHub", "Problem"].map((h) => <th key={h} scope="col" className="py-1 pr-4 font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.runs.map((r) => (
                <tr key={r.id} className="border-t border-slate-100">
                  <td className="py-1.5 pr-4 whitespace-nowrap">{when(r.startedAt)}</td>
                  <td className="py-1.5 pr-4">{r.repository}</td>
                  <td className="py-1.5 pr-4">{KIND[r.kind] ?? r.kind}</td>
                  <td className={`py-1.5 pr-4 ${r.status === "failed" ? "text-red-700" : ""}`}>{STATUS[r.status] ?? r.status}</td>
                  <td className="py-1.5 pr-4">{r.prCount}</td>
                  <td className="py-1.5 pr-4">{r.requestCount}</td>
                  <td className="py-1.5 pr-4">{r.errorCode ?? "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {next !== null && <button type="button" className={`mt-3 ${SETTINGS_BUTTON_CLASS}`} aria-disabled={busy} onClick={() => { if (!busy) void older(next); }}>Show older runs</button>}
    </div>
  );
}
