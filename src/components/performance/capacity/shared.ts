// Client-side helpers shared by the Capacity screen. Types only come from the (pure) capacity lib; nothing server-side is imported.

import { ALL_SQUADS } from "@/lib/capacity/allSquads";

export type Caps = { individual: boolean; edit: boolean; override: boolean; snapshot: boolean };

export type MembershipRow = { id: number; jiraUserId: number; squad: string; allocationPct: number; validFrom: string; validTo: string | null; source: string; note: string | null; version: number };
export type ScheduleRow = { id: number; jiraUserId: number; hoursPerDay: number; workDays: number[]; holidayRegion: string | null; validFrom: string; validTo: string | null; source: string; version: number };
export type AdjustmentRow = { id: number; jiraUserId: number; kind: "non_delivery" | "override" | "planned"; startDate: string; endDate: string; hours: number; basis: "per_day" | "total"; squad: string | null; projectKey: string | null; label: string | null; justification: string | null; source: string; version: number };
export type PersonRecords = { memberships: MembershipRow[]; schedules: ScheduleRow[]; adjustments: AdjustmentRow[] };

export type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string; status: number };

/** One fetch wrapper: the server's `message` is always surfaced verbatim on failure. */
export async function api<T>(url: string, init?: { method: "POST" | "PATCH" | "DELETE"; body?: unknown }): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, {
      method: init?.method ?? "GET",
      cache: "no-store",
      headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
    if (!res.ok || body.success === false) return { ok: false, status: res.status, message: body.message ?? "Something went wrong. Please try again." };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, status: 0, message: "Network error. Please try again." };
  }
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export const num = (v: number | null | undefined): string => (v === null || v === undefined ? "-" : Number.isInteger(v) ? String(v) : v.toFixed(1));
export const fmtDate = (ymd: string | null | undefined): string => (ymd ? new Date(`${ymd}T00:00:00.000Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "-");
export const fmtDateTime = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");

const FLAG_LABEL: Record<string, string> = {
  allocation_over_100: "Allocation over 100%",
  overlapping_schedules: "Overlapping schedules",
  no_schedule: "No schedule recorded",
  schedule_gap: "Gap in schedule",
  override_applied: "Override applied",
  zero_capacity: "Zero capacity",
};
export const humanize = (code: string): string => FLAG_LABEL[code] ?? code.replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase());

export function humanAction(action: string): string {
  const parts = action.replace(/^capacity\./, "").split(".");
  const [what, verb] = parts.length > 1 ? parts : ["record", parts[0]];
  const noun: Record<string, string> = { membership: "Membership", schedule: "Schedule", non_delivery: "Non-delivery hours", planned: "Planned hours", override: "Override", holiday: "Holiday", snapshot: "Snapshot" };
  return `${noun[what] ?? humanize(what)} ${verb ?? ""}`.trim();
}

/** A short, factual description of what an audit entry changed, built from its stored state. */
export function auditSummary(after: Record<string, unknown> | null, before: Record<string, unknown> | null): string {
  const s = after ?? before;
  if (!s) return "-";
  const bits: string[] = [];
  const get = (k: string) => (s[k] === undefined || s[k] === null || s[k] === "" ? null : String(s[k]));
  const squad = get("squad");
  if (squad) bits.push(squad);
  const pct = get("allocationPct");
  if (pct) bits.push(`${pct}%`);
  const hpd = get("hoursPerDay");
  if (hpd) bits.push(`${hpd} h/day`);
  const hours = get("hours");
  if (hours) bits.push(`${hours} h`);
  const label = get("label");
  if (label) bits.push(label);
  const from = get("validFrom") ?? get("startDate");
  const to = get("validTo") ?? get("endDate");
  if (from) bits.push(`${from}${to ? ` to ${to}` : " onward"}`);
  return bits.length ? bits.join(" · ") : "-";
}

export const isYmdString = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00.000Z`));

// ---------- edit forms: validation and payloads (pure, so they are tested without a browser) ----------

export const OVERRIDE_JUSTIFICATION_MIN = 10;
export const OVERRIDE_JUSTIFICATION_MAX = 500;
const REGION = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,4})?$/;
const PROJECT = /^[A-Za-z][A-Za-z0-9_]{1,19}$/;

export type MembershipForm = { squad: string; pct: string; from: string; to: string };
export type ScheduleForm = { hours: string; days: number[]; region: string; from: string };
export type AdjustmentForm = { kind: AdjustmentRow["kind"]; start: string; end: string; hours: string; basis: "per_day" | "total"; label: string; squad: string; project: string; why: string };

/** Each function returns the reasons a form cannot be saved yet; an empty list means it can. */
export function membershipProblems(f: MembershipForm): string[] {
  const p: string[] = [];
  const pct = Number(f.pct);
  if (f.squad.trim().length === 0) p.push("Enter a squad.");
  if (f.pct.trim() === "" || !Number.isInteger(pct) || pct < 1 || pct > 100) p.push("Share of time must be a whole number from 1 to 100.");
  if (f.from === "") p.push("Enter a start date.");
  if (f.from !== "" && f.to !== "" && f.to < f.from) p.push("The end date is before the start date.");
  return p;
}

export function scheduleProblems(f: ScheduleForm): string[] {
  const p: string[] = [];
  const h = Number(f.hours);
  if (f.hours.trim() === "" || !Number.isFinite(h) || h <= 0 || h > 24) p.push("Hours per day must be more than 0 and at most 24.");
  if (f.days.length === 0) p.push("Choose at least one working day.");
  if (f.from === "") p.push("Enter an effective date.");
  if (f.region !== "" && !REGION.test(f.region)) p.push("Holiday region must look like ID or GB-ENG.");
  return p;
}

export function adjustmentProblems(f: AdjustmentForm): string[] {
  const p: string[] = [];
  const h = Number(f.hours);
  if (f.hours.trim() === "" || !Number.isFinite(h) || h < 0) p.push("Hours must be zero or more.");
  else if (f.kind === "non_delivery" && f.basis === "per_day" && h > 24) p.push("Hours per day cannot exceed 24.");
  if (f.start === "" || f.end === "") p.push("Enter both dates.");
  else if (f.end < f.start) p.push("The end date is before the start date.");
  if (f.kind === "override") {
    const n = f.why.trim().length;
    if (n < OVERRIDE_JUSTIFICATION_MIN) p.push(`An override needs a justification of at least ${OVERRIDE_JUSTIFICATION_MIN} characters (${OVERRIDE_JUSTIFICATION_MIN - n} more needed).`);
    if (n > OVERRIDE_JUSTIFICATION_MAX) p.push(`The justification is limited to ${OVERRIDE_JUSTIFICATION_MAX} characters.`);
  }
  if (f.project !== "" && !PROJECT.test(f.project)) p.push("Project key must start with a letter (letters, digits, underscore; 2 to 20 characters).");
  return p;
}

export const membershipPayload = (uid: number, f: MembershipForm) => ({ type: "membership" as const, jiraUserId: uid, squad: f.squad.trim(), allocationPct: Number(f.pct), validFrom: f.from, validTo: f.to || null, closeOpen: true });
export const schedulePayload = (uid: number, f: ScheduleForm) => ({ type: "schedule" as const, jiraUserId: uid, hoursPerDay: Number(f.hours), workDays: [...f.days].sort((a, b) => a - b), holidayRegion: f.region.trim() || null, validFrom: f.from, closeOpen: true });
export const adjustmentPayload = (uid: number, f: AdjustmentForm) => ({
  type: "adjustment" as const, jiraUserId: uid, kind: f.kind, startDate: f.start, endDate: f.end, hours: Number(f.hours),
  basis: f.kind === "non_delivery" ? f.basis : ("total" as const),
  label: f.label.trim() || null,
  squad: f.kind === "planned" ? f.squad.trim() || null : null,
  projectKey: f.kind === "planned" ? f.project.trim() || null : null,
  justification: f.kind === "override" ? f.why.trim() : null,
});

/** "End on date" on a record in force: carries the version the user was looking at so the server can refuse a stale write (409). */
export const endRecordPayload = (type: "membership" | "schedule", row: { id: number; version: number }, validTo: string) => ({ type, id: row.id, version: row.version, patch: { validTo } });

/** The server's message is kept verbatim; a 409 (stale version or overlap) also says the list was refreshed, because the panel reloads it. */
export function failureMessage(r: { status: number; message: string }): string {
  return r.status === 409 ? `${r.message} The records below were refreshed with the latest version.` : r.message;
}

// ---------- heatmap cells ----------

export type HeatCell = {
  /** known: every member day has a schedule. partial: some do not. unknown: none does. not_member: no membership that week. */
  status: "known" | "partial" | "unknown" | "not_member";
  availableDays: number;
  deliveryHours: number;
  holidayDays: number;
  leaveDays: number;
  unknownDays: number;
};
export type CellKind = "unknown" | "not_member" | "zero" | "partial" | "value";

/** Unknown is never zero: a person with no schedule is "unknown", and only a known schedule that leaves nothing available is "zero". */
export function classifyCell(c: HeatCell): CellKind {
  if (c.status === "not_member") return "not_member";
  if (c.status === "unknown") return "unknown";
  if (c.availableDays <= 0) return c.status === "partial" ? "partial" : "zero";
  return c.status === "partial" ? "partial" : "value";
}

/** 1 (lightest) to 4 (darkest), relative to the largest value in the grid. Values at or below zero have no bucket (0). */
export function intensityBucket(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (!(value > 0) || !(max > 0)) return 0;
  const r = value / max;
  return r > 0.75 ? 4 : r > 0.5 ? 3 : r > 0.25 ? 2 : 1;
}

export function cellLabel(name: string, week: string, c: HeatCell): string {
  const kind = classifyCell(c);
  const extras = [c.holidayDays > 0 ? `${c.holidayDays} holiday day${c.holidayDays === 1 ? "" : "s"}` : null, c.leaveDays > 0 ? `${c.leaveDays} leave day${c.leaveDays === 1 ? "" : "s"}` : null].filter(Boolean).join(", ");
  const tail = extras ? `; ${extras}` : "";
  if (kind === "not_member") return `${name}, week of ${week}: not a member this week`;
  if (kind === "unknown") return `${name}, week of ${week}: Unknown, no working schedule recorded (not zero)${tail}`;
  const base = `${name}, week of ${week}: ${num(c.availableDays)} available days, ${num(c.deliveryHours)} delivery hours`;
  if (kind === "partial") return `${base}; partial, ${num(c.unknownDays)} day${c.unknownDays === 1 ? "" : "s"} without a schedule are not counted${tail}`;
  if (kind === "zero") return `${name}, week of ${week}: 0 available days, 0 delivery hours (scheduled but fully unavailable)${tail}`;
  return `${base}${tail}`;
}

// ---------- squad selector ----------

/** The squad dropdown: "All squads" first, then the real squads in the order given (alphabetical from the server). */
export function squadOptions(squads: string[]): { value: string; label: string }[] {
  return [{ value: ALL_SQUADS, label: "All squads" }, ...squads.map((s) => ({ value: s, label: s }))];
}
