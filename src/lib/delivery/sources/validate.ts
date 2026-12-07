// Pure validation for the Delivery Sources admin area. No database, no clock (today is an input).

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

export const YMD = /^\d{4}-\d{2}-\d{2}$/;
export function isYmd(s: unknown): s is string {
  if (typeof s !== "string" || !YMD.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export const ymdDate = (s: string): Date => new Date(`${s}T00:00:00.000Z`);
export const dateYmd = (d: Date): string => d.toISOString().slice(0, 10);
export function addDays(s: string, n: number): string {
  return dateYmd(new Date(ymdDate(s).getTime() + n * 86_400_000));
}

export const MIN_DATE = "2000-01-01";
const MAX_FUTURE_DAYS = 366;

export type MappingInput = { repositoryId: number; squad: string; effectiveFrom: string };
export type Overlap = { id: number; squad: string; effectiveFrom: string; effectiveTo: string | null };
export type MappingPlan = { ok: true; endOpen: Overlap | null } | { ok: false; message: string };

const posInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v < 2_147_483_647;
export const cleanSquad = (v: unknown): string | null => (typeof v === "string" && v.trim() && v.trim().length <= 100 && !/[\u0000-\u001f<>]/.test(v) ? v.trim() : null);

export function parseMapping(raw: Record<string, unknown>, today: string): Parsed<MappingInput> {
  if (!posInt(raw.repositoryId)) return { ok: false, message: "repositoryId must be a positive integer." };
  const squad = cleanSquad(raw.squad);
  if (!squad) return { ok: false, message: "Choose a squad." };
  if (!isYmd(raw.effectiveFrom)) return { ok: false, message: "Effective from must be a date (YYYY-MM-DD)." };
  if (raw.effectiveFrom < MIN_DATE) return { ok: false, message: `Effective from cannot be before ${MIN_DATE}.` };
  if (raw.effectiveFrom > addDays(today, MAX_FUTURE_DAYS)) return { ok: false, message: "Effective from cannot be more than a year ahead." };
  return { ok: true, value: { repositoryId: raw.repositoryId, squad, effectiveFrom: raw.effectiveFrom } };
}

/**
 * A new mapping is open-ended from `from`. At most one mapping may be open at a time: an open mapping that started before `from` is ended the
 * day before; any other overlap (a closed mapping reaching `from` or later, or an open one starting on/after `from`) is a conflict.
 */
export function planMapping(existing: Overlap[], from: string, squad: string): MappingPlan {
  let endOpen: Overlap | null = null;
  for (const m of existing) {
    if (m.effectiveTo === null) {
      if (m.effectiveFrom >= from) return { ok: false, message: `This repository already has a mapping that starts on ${m.effectiveFrom} (squad ${m.squad}). End or delete it first.` };
      if (m.squad === squad) return { ok: false, message: `This repository is already mapped to ${squad} since ${m.effectiveFrom}.` };
      endOpen = m;
    } else if (m.effectiveTo >= from) {
      return { ok: false, message: `This overlaps a mapping that runs ${m.effectiveFrom} to ${m.effectiveTo}. Choose a later start date.` };
    }
  }
  return { ok: true, endOpen };
}

export function parseEndMapping(raw: Record<string, unknown>, today: string): Parsed<{ id: number; effectiveTo: string }> {
  if (!posInt(raw.id)) return { ok: false, message: "id must be a positive integer." };
  const to = raw.effectiveTo === undefined || raw.effectiveTo === null || raw.effectiveTo === "" ? today : raw.effectiveTo;
  if (!isYmd(to)) return { ok: false, message: "End date must be a date (YYYY-MM-DD)." };
  return { ok: true, value: { id: raw.id, effectiveTo: to } };
}

export type LinkInput = { incidentId: number; deploymentId: number; evidence: "explicit_link"; note: string };
export function parseLink(raw: Record<string, unknown>, requireEvidence = true): Parsed<LinkInput> {
  if (!posInt(raw.incidentId) || !posInt(raw.deploymentId)) return { ok: false, message: "incidentId and deploymentId must be positive integers." };
  if (requireEvidence && raw.evidence !== "explicit_link") return { ok: false, message: 'evidence must be "explicit_link". A time-window candidate can never qualify.' };
  // Confirming a cause is an attribution claim: the supporting evidence must be written down (not needed to remove a link).
  const note = typeof raw.note === "string" ? raw.note.trim() : "";
  if (requireEvidence && (note.length < 10 || note.length > 500)) return { ok: false, message: "Say why this deployment caused the incident (10 to 500 characters): what evidence links them." };
  return { ok: true, value: { incidentId: raw.incidentId, deploymentId: raw.deploymentId, evidence: "explicit_link", note } };
}

export function parsePage(q: URLSearchParams, defaults = { pageSize: 50, max: 100 }): { page: number; pageSize: number } | { error: string } {
  const read = (k: string, d: number) => {
    const v = q.get(k);
    if (v === null || v === "") return d;
    return /^\d{1,6}$/.test(v) ? Number(v) : NaN;
  };
  const page = read("page", 1), pageSize = read("pageSize", defaults.pageSize);
  if (!(page >= 1)) return { error: "page must be a positive integer." };
  if (!(pageSize >= 1 && pageSize <= defaults.max)) return { error: `pageSize must be between 1 and ${defaults.max}.` };
  return { page, pageSize };
}
