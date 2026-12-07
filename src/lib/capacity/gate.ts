import { NextResponse } from "next/server";
import type { User } from "@prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { can, planningEnabled, type CapacityCapability, type PlanningFlag } from "./access";
import { planningContext, SnapshotError, type PlanningContext } from "./load";
import { PlanningError } from "./store";
import { isYmd, validatePeriod } from "./calc";

// The one front door for every Phase 4 route: session, capability, then the feature switch, then the viewer's visibility scope.
// A switched-off feature answers 404 so nothing about it (not even that it exists) is revealed; the capability check comes first so an
// unauthorised caller cannot learn whether the switch is on.

export const NO_STORE = { "Cache-Control": "private, no-store" };
export const json = (body: Record<string, unknown>, status = 200) => NextResponse.json({ success: status < 400, ...body }, { status, headers: NO_STORE });
export const forbidden = () => json({ message: "Forbidden." }, 403);

export type Gate = { ok: true; user: User; ctx: PlanningContext } | { ok: false; response: NextResponse };

export async function gate(flag: PlanningFlag, capability: CapacityCapability): Promise<Gate> {
  const user = await getCurrentUser();
  if (!user || !can(user, capability)) return { ok: false, response: forbidden() };
  if (!(await planningEnabled(flag))) return { ok: false, response: json({ message: "This feature is switched off." }, 404) };
  return { ok: true, user, ctx: await planningContext(user) };
}

export function periodFrom(q: URLSearchParams): { start: string; end: string } | NextResponse {
  const start = q.get("start") ?? "";
  const end = q.get("end") ?? "";
  if (!isYmd(start) || !isYmd(end)) return json({ message: "start and end are required (YYYY-MM-DD)." }, 422);
  const bad = validatePeriod(start, end);
  return bad ? json({ message: bad }, 422) : { start, end };
}

export function squadFrom(q: URLSearchParams): string | null {
  const s = (q.get("squad") ?? "").trim();
  return s && s.length <= 100 && !/[\u0000-\u001f<>]/.test(s) ? s : null;
}

export async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Maps planning/snapshot errors to their HTTP status; anything else is logged and returned as a generic 500. */
export function failure(e: unknown, what: string): NextResponse {
  if (e instanceof PlanningError || e instanceof SnapshotError) return json({ message: e.message }, e.status);
  console.error(`${what} failed:`, e);
  return json({ message: `Could not ${what}.` }, 500);
}
