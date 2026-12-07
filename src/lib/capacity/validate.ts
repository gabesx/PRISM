import { ALL_SQUADS } from "./allSquads";
import { isYmd, type AdjustmentKind } from "./calc";

// Input validation for planning writes. Strict on purpose: unknown fields are dropped, text is trimmed and bounded, numbers are finite.

export type Result<T> = { ok: true; value: T } | { ok: false; message: string };
const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
export const SOURCE_RE = /^[a-z][a-z0-9 _:.-]{0,39}$/i;
const source = (v: unknown): string | null => (v === undefined || v === null || v === "" ? "manual" : typeof v === "string" && SOURCE_RE.test(v.trim()) ? v.trim() : null);
export const SQUAD_RE = /^[^\u0000-\u001f<>]{1,100}$/;
export const REGION_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,4})?$/;
const PROJECT_RE = /^[A-Za-z][A-Za-z0-9_]{1,19}$/;
const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export type MembershipInput = { jiraUserId: number; squad: string; allocationPct: number; validFrom: string; validTo: string | null; source: string; note: string | null };
export function parseMembership(raw: unknown): Result<MembershipInput> {
  if (!isObj(raw)) return fail("Expected an object.");
  const jiraUserId = int(raw.jiraUserId);
  const squad = text(raw.squad, 100);
  const pct = int(raw.allocationPct);
  const validTo = raw.validTo == null || raw.validTo === "" ? null : raw.validTo;
  const src = source(raw.source);
  if (jiraUserId == null || jiraUserId < 1) return fail("jiraUserId is required.");
  if (!squad || squad === ALL_SQUADS || !SQUAD_RE.test(squad)) return fail("A squad name is required (up to 100 characters).");
  if (pct == null || pct < 1 || pct > 100) return fail("allocationPct must be a whole number from 1 to 100.");
  if (!isYmd(raw.validFrom)) return fail("validFrom must be a date (YYYY-MM-DD).");
  if (validTo !== null && !isYmd(validTo)) return fail("validTo must be a date (YYYY-MM-DD) or empty.");
  if (validTo !== null && validTo < raw.validFrom) return fail("validTo is before validFrom.");
  if (!src) return fail("source is not valid.");
  return { ok: true, value: { jiraUserId, squad, allocationPct: pct, validFrom: raw.validFrom, validTo: validTo as string | null, source: src, note: text(raw.note, 200) } };
}

export type ScheduleInput = { jiraUserId: number; hoursPerDay: number; workDays: number[]; holidayRegion: string | null; validFrom: string; validTo: string | null; source: string };
export function parseSchedule(raw: unknown): Result<ScheduleInput> {
  if (!isObj(raw)) return fail("Expected an object.");
  const jiraUserId = int(raw.jiraUserId);
  const hours = num(raw.hoursPerDay);
  const src = source(raw.source);
  const region = raw.holidayRegion == null || raw.holidayRegion === "" ? null : raw.holidayRegion;
  const validTo = raw.validTo == null || raw.validTo === "" ? null : raw.validTo;
  if (jiraUserId == null || jiraUserId < 1) return fail("jiraUserId is required.");
  if (hours == null || hours <= 0 || hours > 24) return fail("hoursPerDay must be more than 0 and at most 24.");
  if (!Array.isArray(raw.workDays) || raw.workDays.length < 1 || raw.workDays.length > 7) return fail("workDays must list 1 to 7 weekdays.");
  const days = [...new Set(raw.workDays.map(int))];
  if (days.some((d) => d == null || d < 1 || d > 7)) return fail("workDays are ISO weekdays: 1 (Monday) to 7 (Sunday).");
  if (region !== null && (typeof region !== "string" || !REGION_RE.test(region))) return fail("holidayRegion is not a valid region code.");
  if (!isYmd(raw.validFrom)) return fail("validFrom must be a date (YYYY-MM-DD).");
  if (validTo !== null && !isYmd(validTo)) return fail("validTo must be a date (YYYY-MM-DD) or empty.");
  if (validTo !== null && validTo < raw.validFrom) return fail("validTo is before validFrom.");
  if (!src) return fail("source is not valid.");
  return { ok: true, value: { jiraUserId, hoursPerDay: hours, workDays: (days as number[]).sort((a, b) => a - b), holidayRegion: region ? (region as string).toUpperCase() : null, validFrom: raw.validFrom, validTo: validTo as string | null, source: src } };
}

export type AdjustmentInput = { jiraUserId: number; kind: AdjustmentKind; startDate: string; endDate: string; hours: number; basis: "per_day" | "total"; squad: string | null; projectKey: string | null; label: string | null; justification: string | null; source: string };
export function parseAdjustment(raw: unknown): Result<AdjustmentInput> {
  if (!isObj(raw)) return fail("Expected an object.");
  const jiraUserId = int(raw.jiraUserId);
  const hours = num(raw.hours);
  const kind = raw.kind;
  const src = source(raw.source);
  if (jiraUserId == null || jiraUserId < 1) return fail("jiraUserId is required.");
  if (kind !== "non_delivery" && kind !== "override" && kind !== "planned") return fail("kind must be non_delivery, override or planned.");
  if (!isYmd(raw.startDate) || !isYmd(raw.endDate)) return fail("startDate and endDate must be dates (YYYY-MM-DD).");
  if (raw.endDate < raw.startDate) return fail("endDate is before startDate.");
  if (hours == null || hours < 0 || hours > 100000) return fail("hours must be a number from 0 to 100000.");
  const basis = raw.basis === "per_day" ? "per_day" : "total";
  if (basis === "per_day" && hours > 24) return fail("hours per day cannot exceed 24.");
  const squad = raw.squad == null || raw.squad === "" ? null : text(raw.squad, 100);
  if (raw.squad && (!squad || squad === ALL_SQUADS || !SQUAD_RE.test(squad))) return fail("squad is not valid.");
  const projectKey = raw.projectKey == null || raw.projectKey === "" ? null : typeof raw.projectKey === "string" && PROJECT_RE.test(raw.projectKey) ? raw.projectKey.toUpperCase() : "bad";
  if (projectKey === "bad") return fail("projectKey is not a valid Jira project key.");
  const justification = text(raw.justification, 500);
  if (kind === "override" && (!justification || justification.length < 10)) return fail("An override needs a written justification of at least 10 characters.");
  if (!src) return fail("source is not valid.");
  return { ok: true, value: { jiraUserId, kind, startDate: raw.startDate, endDate: raw.endDate, hours, basis: kind === "non_delivery" ? basis : "total", squad, projectKey, label: text(raw.label, 100), justification, source: src } };
}

export type HolidayInput = { region: string; onDate: string; name: string; source: string };
export function parseHoliday(raw: unknown): Result<HolidayInput> {
  if (!isObj(raw)) return fail("Expected an object.");
  const region = typeof raw.region === "string" && REGION_RE.test(raw.region) ? raw.region.toUpperCase() : null;
  const name = text(raw.name, 120);
  const src = source(raw.source);
  if (!region) return fail("region is not a valid region code.");
  if (!isYmd(raw.onDate)) return fail("onDate must be a date (YYYY-MM-DD).");
  if (!name) return fail("name is required.");
  if (!src) return fail("source is not valid.");
  return { ok: true, value: { region, onDate: raw.onDate, name, source: src } };
}
