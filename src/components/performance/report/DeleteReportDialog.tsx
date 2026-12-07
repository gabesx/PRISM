"use client";

import { TriangleAlert, X } from "lucide-react";
import { useRef, useState } from "react";
import ModalShell from "@/components/performance/report/ModalShell";

/**
 * Asks before a report is deleted for good. The delete button stays off until the report's release name has been typed exactly,
 * so it cannot happen by a stray click; the server checks the same name again.
 */
export default function DeleteReportDialog({
  report,
  onClose,
  onDeleted,
}: {
  report: { id: number; release: string; projectKey: string };
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const matches = typed.trim() === report.release.trim();
  const name = report.projectKey ? `${report.projectKey}: ${report.release}` : report.release;

  async function remove() {
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/qa/test-report-completion/document", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: report.id, confirm: typed }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.message ?? `Could not delete the report (${res.status}).`);
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete the report.");
      setBusy(false);
    }
  }

  return (
    <ModalShell labelledBy="delete-report-title" onClose={busy ? () => undefined : onClose} widthClass="max-w-lg" initialFocus={input}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void remove();
        }}
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-5">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-600">
              <TriangleAlert aria-hidden className="h-5 w-5" />
            </span>
            <div>
              <h2 id="delete-report-title" className="text-lg font-semibold text-slate-950">
                Delete this report?
              </h2>
              <p className="mt-1 break-words text-sm font-medium text-slate-800">{name}</p>
            </div>
          </div>
          <button type="button" aria-label="Close" disabled={busy} onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50">
            <X aria-hidden className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-3 px-6 py-4 text-sm text-slate-700">
          <p>
            This permanently deletes the report with its scope, testing, all twelve sections and its release checklist. It cannot be undone from the app. An
            administrator can restore it from the audit log if it was deleted by mistake.
          </p>
          <label className="block">
            <span className="mb-1 block text-slate-600">
              To confirm, type the release name: <strong className="select-all break-all text-slate-900">{report.release}</strong>
            </span>
            <input
              ref={input}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              aria-label="Type the release name to confirm"
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-400 disabled:opacity-60"
            />
          </label>
          {error && (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-6 py-4">
          <button type="button" disabled={busy} onClick={onClose} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">
            Cancel
          </button>
          <button
            type="submit"
            disabled={!matches || busy}
            className="rounded-xl bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:bg-red-300"
          >
            {busy ? "Deleting…" : "Delete report"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
