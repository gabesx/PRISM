"use client";

import { useCallback, useState } from "react";
import type { RequestStatus, RequestView } from "@/lib/registration";

export type AuditRow = { id: number; at: string; action: string; actor: string | null; subject: string | null; decision: string | null; role: string | null };
type Filter = RequestStatus | "all";
type Counts = Record<RequestStatus, number>;
type Dialog = { kind: "approve" | "reject" | "reset"; request: RequestView } | null;

const FILTERS: { key: Filter; label: string }[] = [
  { key: "pending", label: "Pending" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Rejected" },
  { key: "all", label: "All" },
];
const BADGE: Record<RequestStatus, string> = {
  pending: "border-amber-200 bg-amber-50 text-amber-700",
  approved: "border-green-200 bg-green-50 text-green-700",
  rejected: "border-red-200 bg-red-50 text-red-700",
};
const MODE_LABEL = { disabled: "Disabled", invitation: "Invitation only", approval: "Approval" } as const;
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—");
const EVENT_LABEL: Record<string, string> = { "registration.requested": "Requested access", "registration.request_decided": "Decision", "registration.request_reset": "Reset to pending" };

export default function RegistrationRequests({ currentUserId, mode, allowedDomains, initial, roles, history }: {
  currentUserId: number;
  mode: keyof typeof MODE_LABEL;
  allowedDomains: string[];
  initial: { requests: RequestView[]; counts: Counts };
  roles: { key: string; label: string }[];
  history: AuditRow[];
}) {
  const [filter, setFilter] = useState<Filter>("pending");
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [role, setRole] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (f: Filter) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/settings/registrations?status=${f}`, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? "Could not load requests.");
      setData({ requests: body.requests, counts: body.counts });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load requests.");
    } finally {
      setLoading(false);
    }
  }, []);
  const choose = (f: Filter) => { setNotice(null); setFilter(f); void load(f); };

  const open = (kind: "approve" | "reject" | "reset", request: RequestView) => { setDialog({ kind, request }); setRole(""); setReason(""); setError(null); };
  const close = () => { if (!busy) setDialog(null); };

  async function submit() {
    if (!dialog) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/settings/registrations/${dialog.request.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(dialog.kind === "approve" ? { action: "approve", role } : dialog.kind === "reject" ? { action: "reject", reason } : { action: "reset" }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message ?? "Could not save the decision.");
      setNotice(dialog.kind === "approve" ? `${dialog.request.name} was approved.` : dialog.kind === "reject" ? `${dialog.request.name} was rejected.` : `${dialog.request.name} is pending again.`);
      setDialog(null);
      await load(filter);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the decision.");
    } finally {
      setBusy(false);
    }
  }

  const th = "px-3 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 whitespace-nowrap";
  const off = mode !== "approval";

  return (
    <div className="space-y-5">
      {off && (
        <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Registration is <b>{MODE_LABEL[mode]}</b>, so new people cannot request access. Existing requests below can still be decided. Change this under Settings → Authentication → Registration.
        </div>
      )}
      {!off && allowedDomains.length === 0 && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          No allowed domains are set, so every new request is refused. Add the Google Workspace domain under Settings → Authentication.
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-slate-600">
        <span>Mode: <b className="text-slate-900">{MODE_LABEL[mode]}</b></span>
        <span>Allowed domains: {allowedDomains.length ? allowedDomains.map((d) => <code key={d} className="mr-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs">{d}</code>) : <span className="text-slate-400">none</span>}</span>
      </div>

      {notice && <div role="status" className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700">{notice}</div>}

      <section className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3" role="group" aria-label="Filter requests">
          {FILTERS.map((f) => {
            const n = f.key === "all" ? data.counts.pending + data.counts.approved + data.counts.rejected : data.counts[f.key];
            return (
              <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => choose(f.key)} className={`rounded-full border px-3 py-1 text-sm font-medium ${filter === f.key ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 text-slate-600 hover:bg-slate-50"}`}>
                {f.label} <span className="opacity-70">{n}</span>
              </button>
            );
          })}
          {loading && <span aria-busy="true" className="text-xs text-slate-400">Loading…</span>}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50">
              <tr><th className={th}>Person</th><th className={th}>Domain</th><th className={th}>Requested</th><th className={th}>Status</th><th className={th}>Decision</th><th className={th}><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.requests.map((r) => (
                <tr key={r.id} className="align-top hover:bg-slate-50/70">
                  <td className="px-3 py-3">
                    <div className="font-medium text-slate-900">{r.name}</div>
                    <div className="break-all text-xs text-slate-500">{r.email}</div>
                  </td>
                  <td className="px-3 py-3"><code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{r.domain}</code></td>
                  <td className="whitespace-nowrap px-3 py-3 text-slate-600">{fmt(r.requestedAt)}</td>
                  <td className="px-3 py-3">
                    <span className={`rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${BADGE[r.status]}`}>{r.status}</span>
                    {r.assignedRole && <div className="mt-1 text-xs text-slate-500">Role: <b className="text-slate-700">{r.assignedRole}</b></div>}
                  </td>
                  <td className="px-3 py-3 text-xs text-slate-600">
                    {r.status === "pending" ? <span className="text-slate-400">—</span> : (
                      <>
                        <div>{r.decidedBy ? `By ${r.decidedBy}` : "By a removed account"} · {fmt(r.decidedAt)}</div>
                        {r.rejectReason && <div className="mt-0.5 text-slate-500">Reason: {r.rejectReason}</div>}
                      </>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-right">
                    {r.status === "pending" && (r.userId === currentUserId ? <span className="text-xs text-slate-400">Your own request</span> : (
                      <span className="inline-flex gap-1.5">
                        <button type="button" onClick={() => open("approve", r)} className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800">Approve</button>
                        <button type="button" onClick={() => open("reject", r)} className="rounded-lg border border-red-200 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50">Reject</button>
                      </span>
                    ))}
                    {r.status === "rejected" && r.userId !== currentUserId && <button type="button" onClick={() => open("reset", r)} className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">Reset</button>}
                  </td>
                </tr>
              ))}
              {data.requests.length === 0 && (
                <tr><td colSpan={6} className="px-3 py-12 text-center text-slate-500">
                  <p className="font-medium text-slate-700">{filter === "pending" ? "No pending requests" : `No ${filter === "all" ? "" : filter + " "}requests`}</p>
                  <p className="mt-1 text-xs">{filter === "pending" ? "New requests appear here when someone signs in with Google from an allowed domain." : "Nothing matches this filter yet."}</p>
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-sm font-semibold text-slate-900">Registration audit history</h2>
        {history.length === 0 ? <p className="mt-2 text-sm text-slate-500">No registration activity yet.</p> : (
          <ul className="mt-2 divide-y divide-slate-100 text-sm">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="text-slate-800">{EVENT_LABEL[h.action] ?? h.action}{h.decision ? `: ${h.decision}` : ""}{h.subject ? ` · ${h.subject}` : ""}{h.role ? ` as ${h.role}` : ""}</span>
                <span className="text-xs text-slate-500">{h.actor ? `by ${h.actor} · ` : ""}{fmt(h.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {dialog && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true" aria-label={`${dialog.kind} request`} onClick={close}>
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-semibold text-slate-900">
              {dialog.kind === "approve" ? "Approve access" : dialog.kind === "reject" ? "Reject request" : "Reset request"}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {dialog.kind === "approve" && <>Let <b>{dialog.request.name}</b> ({dialog.request.email}) sign in. They get exactly the role you choose.</>}
              {dialog.kind === "reject" && <><b>{dialog.request.name}</b> ({dialog.request.email}) will not be able to sign in, and cannot request again unless an administrator resets the request.</>}
              {dialog.kind === "reset" && <>Put <b>{dialog.request.name}</b>&apos;s request back to pending so it can be reviewed again.</>}
            </p>
            {dialog.kind === "approve" && (
              <label className="mt-4 block text-sm font-medium text-slate-700">
                Role
                <select value={role} onChange={(e) => setRole(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                  <option value="">Select a role…</option>
                  {roles.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                </select>
              </label>
            )}
            {dialog.kind === "reject" && (
              <label className="mt-4 block text-sm font-medium text-slate-700">
                Reason <span className="font-normal text-slate-400">(optional)</span>
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </label>
            )}
            {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={close} disabled={busy} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600 hover:bg-slate-50">Cancel</button>
              <button type="button" onClick={submit} disabled={busy || (dialog.kind === "approve" && role === "")} className={`rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${dialog.kind === "reject" ? "bg-red-600 hover:bg-red-700" : "bg-slate-900 hover:bg-slate-800"}`}>
                {busy ? "Saving…" : dialog.kind === "approve" ? "Approve" : dialog.kind === "reject" ? "Reject" : "Reset to pending"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
