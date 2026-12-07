import { isYmd, validatePeriod } from "@/lib/capacity/calc";
import type { WorkforceParams } from "./load";

// Request parsing for the Workforce Analysis routes. Pure: every value is validated and bounded before it reaches a query.

const MAX_TEAMS = 60;
const MAX_ROLES = 30;
const clean = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim().length > 0 && v.trim().length <= max && !/[\u0000-\u001f<>]/.test(v) ? v.trim() : null);

export function parseWorkforceParams(input: { start?: unknown; end?: unknown; teams?: unknown; roles?: unknown; granularity?: unknown }): { ok: true; params: WorkforceParams } | { ok: false; message: string } {
  if (!isYmd(input.start) || !isYmd(input.end)) return { ok: false, message: "start and end are required (YYYY-MM-DD)." };
  const bad = validatePeriod(input.start, input.end);
  if (bad) return { ok: false, message: bad };
  const list = (v: unknown, max: number, cap: number): string[] | null => {
    if (v == null) return [];
    if (!Array.isArray(v)) return null;
    const out = v.map((x) => clean(x, max));
    if (out.some((x) => x === null) || out.length > cap) return null;
    return [...new Set(out as string[])];
  };
  const teams = list(input.teams, 100, MAX_TEAMS);
  if (!teams) return { ok: false, message: "teams must be a short list of team names." };
  const roles = list(input.roles, 60, MAX_ROLES);
  if (!roles) return { ok: false, message: "roles must be a short list of role names." };
  const g = input.granularity ?? "auto";
  if (g !== "auto" && g !== "week" && g !== "month") return { ok: false, message: "granularity is auto, week or month." };
  return { ok: true, params: { start: input.start, end: input.end, teams, roles, granularity: g } };
}

export function paramsFromQuery(q: URLSearchParams) {
  return parseWorkforceParams({ start: q.get("start"), end: q.get("end"), teams: q.getAll("team"), roles: q.getAll("role"), granularity: q.get("granularity") ?? undefined });
}
