"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { adjustmentPayload, adjustmentProblems, api, endRecordPayload, failureMessage, fmtDate, membershipPayload, membershipProblems, num, schedulePayload, scheduleProblems, WEEKDAYS, type AdjustmentRow, type ApiResult, type Caps, type MembershipRow, type PersonRecords, type ScheduleRow } from "@/components/performance/capacity/shared";

const input = "w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500";
const btn = "rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50";
const btnGhost = "rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:cursor-not-allowed disabled:opacity-50";

const todayYmd = () => new Date().toISOString().slice(0, 10);
const inForce = (r: { validFrom: string; validTo: string | null }) => r.validFrom <= todayYmd() && (r.validTo === null || r.validTo >= todayYmd());
const isOpenEnded = (r: { validTo: string | null }) => r.validTo === null || r.validTo >= todayYmd();

function Field({ label, children, hint }: { label: string; children: (id: string) => ReactNode; hint?: ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-slate-600">{label}</label>
      {children(id)}
      {hint && <div className="text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

/** A form that blocks double submission and shows the server's message verbatim in an aria-live region. */
function FormShell({ title, submitLabel, onSubmit, children, problems = [] }: { title: string; submitLabel: string; onSubmit: () => Promise<ApiResult<unknown>>; children: ReactNode; problems?: string[] }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  async function handle(e: FormEvent) {
    e.preventDefault();
    if (pending || problems.length > 0) return;
    setPending(true);
    setError(null);
    setDone(false);
    const r = await onSubmit();
    setPending(false);
    if (!r.ok) setError(failureMessage(r));
    else setDone(true);
  }
  return (
    <form onSubmit={handle} className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3" aria-label={title}>
      <h4 className="text-sm font-semibold text-slate-900">{title}</h4>
      {children}
      {problems.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-800">{problems.map((m) => <li key={m}>{m}</li>)}</ul>}
      <div className="flex items-center gap-3">
        <button type="submit" className={btn} disabled={pending || problems.length > 0}>{pending ? "Saving…" : submitLabel}</button>
        <span aria-live="polite" className="text-xs">
          {error && <span role="alert" className="text-red-700">{error}</span>}
          {done && !error && <span className="text-emerald-700">Saved.</span>}
        </span>
      </div>
    </form>
  );
}

function Source({ s }: { s: string }) {
  return <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600" title="Where this record came from">Source: {s}</span>;
}

/** "End on date": the only change allowed on a record already in force. */
function EndOnDate({ onEnd, minDate }: { onEnd: (date: string) => Promise<ApiResult<unknown>>; minDate: string }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(todayYmd() > minDate ? todayYmd() : minDate);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  if (!open) return <button type="button" className={btnGhost} onClick={() => setOpen(true)}>End on date</button>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="sr-only">End date</label>
      <input id={id} type="date" className="rounded-lg border border-slate-300 px-2 py-1 text-xs" value={date} min={minDate} onChange={(e) => setDate(e.target.value)} />
      <button type="button" className={btnGhost} disabled={pending || !date} onClick={async () => { setPending(true); setError(null); const r = await onEnd(date); setPending(false); if (!r.ok) setError(failureMessage(r)); }}>{pending ? "Saving…" : "Confirm end"}</button>
      <button type="button" className={btnGhost} onClick={() => setOpen(false)}>Cancel</button>
      <span aria-live="polite">{error && <span role="alert" className="text-xs text-red-700">{error}</span>}</span>
    </span>
  );
}

function DeleteButton({ onDelete, label }: { onDelete: () => Promise<ApiResult<unknown>>; label: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" className={btnGhost} disabled={pending} aria-label={label} onClick={async () => { setPending(true); setError(null); const r = await onDelete(); setPending(false); if (!r.ok) setError(r.message); }}>{pending ? "Deleting…" : "Delete"}</button>
      <span aria-live="polite">{error && <span role="alert" className="text-xs text-red-700">{error}</span>}</span>
    </span>
  );
}

const RECORDS = "/api/performance/capacity/records";

export default function EditPanel({ person, caps, squads, currentSquad, onClose, onChanged }: { person: { jiraUserId: number; name: string }; caps: Caps; squads: string[]; currentSquad: string; onClose: () => void; onChanged: () => void }) {
  const [records, setRecords] = useState<PersonRecords | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const uid = person.jiraUserId;

  useEffect(() => {
    let cancelled = false;
    api<PersonRecords>(`${RECORDS}?jiraUserId=${uid}`).then((r) => {
      if (cancelled) return;
      if (r.ok) { setRecords(r.data); setLoadError(null); } else setLoadError(r.message);
    });
    return () => { cancelled = true; };
  }, [uid, nonce]);

  // Esc closes; Tab stays inside the dialog; focus moves in on open (the opener restores focus on close).
  useEffect(() => {
    const el = panelRef.current;
    el?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
      if (e.key !== "Tab" || !el) return;
      const f = Array.from(el.querySelectorAll<HTMLElement>("a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])"));
      if (f.length === 0) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const refreshed = useCallback(() => { setNonce((n) => n + 1); onChanged(); }, [onChanged]);

  /** Wrap a write so a success refetches both the panel's records and the page's capacity view. */
  const write = useCallback(async (method: "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<ApiResult<unknown>> => {
    const r = await api<unknown>(url, { method, body });
    // A stale version or overlap means the panel is showing old records: reload them so the next attempt starts from the truth.
    if (r.ok || r.status === 409) refreshed();
    return r;
  }, [refreshed]);

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={headingId} tabIndex={-1} className="h-full w-full max-w-xl overflow-y-auto bg-white p-4 shadow-xl focus:outline-none">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id={headingId} className="text-lg font-semibold text-slate-900">{person.name}</h2>
            <p className="text-xs text-slate-500">Planning records. Records already in force can only be ended; to change hours or share, add a new record from a date.</p>
          </div>
          <button type="button" className={btnGhost} onClick={onClose} aria-label="Close panel">Close (Esc)</button>
        </div>

        <div aria-live="polite" className="mt-3">
          {loadError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{loadError} <button type="button" className="underline" onClick={() => setNonce((n) => n + 1)}>Retry</button></p>}
          {!records && !loadError && <p className="text-sm text-slate-500" role="status">Loading records…</p>}
        </div>

        {records && (
          <div className="mt-4 space-y-6">
            <MembershipSection uid={uid} rows={records.memberships} squads={squads} currentSquad={currentSquad} write={write} />
            <ScheduleSection uid={uid} rows={records.schedules} write={write} />
            <AdjustmentSection uid={uid} rows={records.adjustments} squads={squads} currentSquad={currentSquad} canOverride={caps.override} write={write} />
          </div>
        )}
      </div>
    </div>
  );
}

type Write = (method: "POST" | "PATCH" | "DELETE", url: string, body?: unknown) => Promise<ApiResult<unknown>>;

function RecordItem({ children, actions, source }: { children: ReactNode; actions?: ReactNode; source: string }) {
  return (
    <li className="space-y-1.5 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm text-slate-800">{children}</div>
        <Source s={source} />
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </li>
  );
}

const range = (from: string, to: string | null) => `${fmtDate(from)} to ${to ? fmtDate(to) : "open-ended"}`;

export function MembershipSection({ uid, rows, squads, currentSquad, write }: { uid: number; rows: MembershipRow[]; squads: string[]; currentSquad: string; write: Write }) {
  const [squad, setSquad] = useState(currentSquad);
  const [pct, setPct] = useState("100");
  const [from, setFrom] = useState(todayYmd());
  const [to, setTo] = useState("");
  const form = { squad, pct, from, to };
  const problems = membershipProblems(form);
  const dl = useId();
  return (
    <section aria-label="Memberships" className="space-y-3">
      <h3 className="text-sm font-semibold text-slate-900">Squad memberships</h3>
      {rows.length === 0 ? <p className="text-sm text-slate-500">No membership records. The squad comes from the roster until one is added.</p> : (
        <ul className="divide-y divide-slate-100" role="list">
          {rows.map((m) => (
            <RecordItem key={m.id} source={m.source} actions={isOpenEnded(m) && (
              <>
                {inForce(m) ? <EndOnDate minDate={m.validFrom} onEnd={(d) => write("PATCH", RECORDS, endRecordPayload("membership", m, d))} /> : <DeleteButton label={`Delete membership in ${m.squad} from ${m.validFrom}`} onDelete={() => write("DELETE", `${RECORDS}?type=membership&id=${m.id}`)} />}
                <button type="button" className={btnGhost} onClick={() => { setSquad(m.squad); setPct(String(m.allocationPct)); }}>Add new from date</button>
              </>
            )}>
              <span className="font-medium">{m.squad}</span> · {m.allocationPct}% · {range(m.validFrom, m.validTo)}
              {m.note && <span className="block text-xs text-slate-500">{m.note}</span>}
            </RecordItem>
          ))}
        </ul>
      )}
      <FormShell title="Add or change membership" submitLabel="Save membership" problems={problems} onSubmit={() => write("POST", RECORDS, membershipPayload(uid, form))}>
        <p className="text-xs text-slate-500">A new record from a date ends the person&apos;s open record in the same squad the day before.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Squad">{(id) => <><input id={id} list={dl} className={input} value={squad} maxLength={100} onChange={(e) => setSquad(e.target.value)} required /><datalist id={dl}>{squads.map((s) => <option key={s} value={s} />)}</datalist></>}</Field>
          <Field label="Share of their time (%)">{(id) => <input id={id} type="number" min={1} max={100} step={1} className={input} value={pct} onChange={(e) => setPct(e.target.value)} required />}</Field>
          <Field label="From">{(id) => <input id={id} type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} required />}</Field>
          <Field label="To (optional)">{(id) => <input id={id} type="date" className={input} value={to} min={from} onChange={(e) => setTo(e.target.value)} />}</Field>
        </div>
      </FormShell>
    </section>
  );
}

export function ScheduleSection({ uid, rows, write }: { uid: number; rows: ScheduleRow[]; write: Write }) {
  const [hours, setHours] = useState("8");
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [region, setRegion] = useState("");
  const [from, setFrom] = useState(todayYmd());
  const form = { hours, days, region, from };
  const problems = scheduleProblems(form);
  return (
    <section aria-label="Schedules" className="space-y-3">
      <h3 className="text-sm font-semibold text-slate-900">Working schedules</h3>
      {rows.length === 0 ? <p className="text-sm text-slate-500">No schedule recorded. Capacity for this person is Unknown, not zero.</p> : (
        <ul className="divide-y divide-slate-100" role="list">
          {rows.map((s) => (
            <RecordItem key={s.id} source={s.source} actions={isOpenEnded(s) && (
              <>
                {inForce(s) ? <EndOnDate minDate={s.validFrom} onEnd={(d) => write("PATCH", RECORDS, endRecordPayload("schedule", s, d))} /> : <DeleteButton label={`Delete schedule from ${s.validFrom}`} onDelete={() => write("DELETE", `${RECORDS}?type=schedule&id=${s.id}`)} />}
                <button type="button" className={btnGhost} onClick={() => { setHours(String(s.hoursPerDay)); setDays(s.workDays); setRegion(s.holidayRegion ?? ""); }}>Add new from date</button>
              </>
            )}>
              {num(s.hoursPerDay)} h/day · {s.workDays.map((d) => WEEKDAYS[d - 1]).join(", ")} · holidays: {s.holidayRegion ?? "none set"} · {range(s.validFrom, s.validTo)}
            </RecordItem>
          ))}
        </ul>
      )}
      <FormShell title="Add or replace schedule" submitLabel="Save schedule" problems={problems} onSubmit={() => write("POST", RECORDS, schedulePayload(uid, form))}>
        <p className="text-xs text-slate-500">The open schedule is ended the day before the date below.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Hours per working day">{(id) => <input id={id} type="number" min={0.5} max={24} step={0.5} className={input} value={hours} onChange={(e) => setHours(e.target.value)} required />}</Field>
          <Field label="Effective from">{(id) => <input id={id} type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} required />}</Field>
          <Field label="Holiday region (e.g. ID)" hint="Leave empty for no regional holidays.">{(id) => <input id={id} className={input} value={region} maxLength={8} onChange={(e) => setRegion(e.target.value)} />}</Field>
        </div>
        <fieldset>
          <legend className="text-xs font-medium text-slate-600">Working days</legend>
          <div className="mt-1 flex flex-wrap gap-3">
            {WEEKDAYS.map((w, i) => (
              <label key={w} className="inline-flex items-center gap-1 text-sm text-slate-700">
                <input type="checkbox" checked={days.includes(i + 1)} onChange={(e) => setDays((cur) => (e.target.checked ? [...cur, i + 1].sort((a, b) => a - b) : cur.filter((d) => d !== i + 1)))} className="focus-visible:ring-2 focus-visible:ring-slate-500" />
                {w}
              </label>
            ))}
          </div>
        </fieldset>
      </FormShell>
    </section>
  );
}

const KIND_LABEL: Record<AdjustmentRow["kind"], string> = { non_delivery: "Non-delivery", planned: "Planned", override: "Override" };

export function AdjustmentSection({ uid, rows, squads, currentSquad, canOverride, write }: { uid: number; rows: AdjustmentRow[]; squads: string[]; currentSquad: string; canOverride: boolean; write: Write }) {
  return (
    <section aria-label="Adjustments" className="space-y-3">
      <h3 className="text-sm font-semibold text-slate-900">Non-delivery, planned and override hours</h3>
      {rows.length === 0 ? <p className="text-sm text-slate-500">No adjustments recorded.</p> : (
        <ul className="divide-y divide-slate-100" role="list">
          {rows.map((a) => (
            <RecordItem key={a.id} source={a.source} actions={<DeleteButton label={`Delete ${KIND_LABEL[a.kind]} record from ${a.startDate}`} onDelete={() => write("DELETE", `${RECORDS}?type=adjustment&id=${a.id}`)} />}>
              <span className="font-medium">{KIND_LABEL[a.kind]}</span> · {num(a.hours)} h{a.kind === "non_delivery" ? (a.basis === "per_day" ? " per day" : " in total") : ""} · {range(a.startDate, a.endDate)}
              {a.label && <span> · {a.label}</span>}
              {(a.squad || a.projectKey) && <span className="text-slate-500"> · {[a.squad, a.projectKey].filter(Boolean).join(" / ")}</span>}
              {a.justification && <span className="block text-xs text-slate-500">Justification: {a.justification}</span>}
            </RecordItem>
          ))}
        </ul>
      )}
      <AdjustmentForm uid={uid} kind="non_delivery" squads={squads} currentSquad={currentSquad} write={write} />
      <AdjustmentForm uid={uid} kind="planned" squads={squads} currentSquad={currentSquad} write={write} />
      {canOverride && <AdjustmentForm uid={uid} kind="override" squads={squads} currentSquad={currentSquad} write={write} />}
    </section>
  );
}

function AdjustmentForm({ uid, kind, squads, currentSquad, write }: { uid: number; kind: AdjustmentRow["kind"]; squads: string[]; currentSquad: string; write: Write }) {
  const [start, setStart] = useState(todayYmd());
  const [end, setEnd] = useState(todayYmd());
  const [hours, setHours] = useState("");
  const [basis, setBasis] = useState<"per_day" | "total">("total");
  const [label, setLabel] = useState("");
  const [squad, setSquad] = useState("");
  const [project, setProject] = useState("");
  const [why, setWhy] = useState("");
  const whyLen = why.trim().length;
  const form = { kind, start, end, hours, basis, label, squad, project, why };
  const problems = adjustmentProblems(form);
  const dl = useId();
  const title = kind === "non_delivery" ? "Add non-delivery hours" : kind === "planned" ? "Add planned hours" : "Add override of delivery hours";
  return (
    <FormShell title={title} submitLabel="Save" problems={problems} onSubmit={() => write("POST", RECORDS, adjustmentPayload(uid, form))}>
      {kind === "override" && <p className="text-xs text-amber-800">An override replaces the computed delivery hours for the range. It is always recorded with your name and justification.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From">{(id) => <input id={id} type="date" className={input} value={start} onChange={(e) => setStart(e.target.value)} required />}</Field>
        <Field label="To">{(id) => <input id={id} type="date" className={input} value={end} min={start} onChange={(e) => setEnd(e.target.value)} required />}</Field>
        <Field label={kind === "override" ? "Delivery hours (replacement total)" : "Hours"}>{(id) => <input id={id} type="number" min={0} step={0.5} className={input} value={hours} onChange={(e) => setHours(e.target.value)} required />}</Field>
        {kind === "non_delivery" && (
          <Field label="Hours are">{(id) => (
            <select id={id} className={input} value={basis} onChange={(e) => setBasis(e.target.value as "per_day" | "total")}>
              <option value="total">a total, spread over available days</option>
              <option value="per_day">per available working day</option>
            </select>
          )}</Field>
        )}
        {kind !== "override" && <Field label={kind === "non_delivery" ? "Label (e.g. Interviews)" : "Label (optional)"}>{(id) => <input id={id} className={input} value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} />}</Field>}
        {kind === "planned" && (
          <>
            <Field label={`Squad (optional, default ${currentSquad})`}>{(id) => <><input id={id} list={dl} className={input} value={squad} maxLength={100} onChange={(e) => setSquad(e.target.value)} /><datalist id={dl}>{squads.map((s) => <option key={s} value={s} />)}</datalist></>}</Field>
            <Field label="Project key (optional)">{(id) => <input id={id} className={input} value={project} maxLength={20} onChange={(e) => setProject(e.target.value)} />}</Field>
          </>
        )}
      </div>
      {kind === "override" && (
        <Field label="Justification (required, at least 10 characters)" hint={<span aria-live="polite">{whyLen} / 500 characters{whyLen < 10 ? ` (${10 - whyLen} more needed)` : ""}</span>}>
          {(id) => <textarea id={id} className={input} rows={3} maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} required />}
        </Field>
      )}
    </FormShell>
  );
}
