import { NextResponse } from "next/server";
import type { User } from "@prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { planningContext, type PlanningContext } from "@/lib/capacity/load";
import { can, deliveryEnabled, type DeliveryCapability, type DeliveryFlag } from "./access";
import { deliveryScope, type DeliveryScope } from "./scope";

// The one front door for every Phase 5 route: session, capability, then the feature switch (404 so nothing is revealed), then the viewer's
// repository scope. The capability check comes first so an unauthorised caller cannot learn whether a switch is on. Responses are never cached.

export const NO_STORE = { "Cache-Control": "private, no-store" };
export const json = (body: Record<string, unknown>, status = 200) => NextResponse.json({ success: status < 400, ...body }, { status, headers: NO_STORE });

export type DeliveryGate = { ok: true; user: User; ctx: PlanningContext; scope: DeliveryScope } | { ok: false; response: NextResponse };

export async function deliveryGate(flag: DeliveryFlag, capability: DeliveryCapability): Promise<DeliveryGate> {
  const user = await getCurrentUser();
  if (!user || !can(user, capability)) return { ok: false, response: json({ message: "Forbidden." }, 403) };
  if (!(await deliveryEnabled(flag))) return { ok: false, response: json({ message: "This feature is switched off." }, 404) };
  const ctx = await planningContext(user);
  return { ok: true, user, ctx, scope: await deliveryScope(ctx) };
}

export async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Parses ?from=&to= (YYYY-MM-DD, inclusive days, at most 366) into half-open UTC instants [from, to+1day). */
export function rangeFrom(q: URLSearchParams): { from: Date; to: Date } | NextResponse {
  const f = q.get("from") ?? "", t = q.get("to") ?? "";
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(f) || !re.test(t)) return json({ message: "from and to are required (YYYY-MM-DD)." }, 422);
  const from = new Date(`${f}T00:00:00.000Z`), end = new Date(`${t}T00:00:00.000Z`);
  if (Number.isNaN(from.getTime()) || Number.isNaN(end.getTime()) || end < from) return json({ message: "The period is not valid." }, 422);
  const to = new Date(end.getTime() + 86_400_000);
  if ((to.getTime() - from.getTime()) / 86_400_000 > 366) return json({ message: "The period can be at most 366 days." }, 422);
  return { from, to };
}
