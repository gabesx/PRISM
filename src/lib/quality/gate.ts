import { NextResponse } from "next/server";
import type { User } from "@prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { can, qualityEnabled, type QualityCapability, type QualityFlag } from "./access";
import { qualityScope, type QualityScope } from "./scope";

// The one front door for every Phase 6 route: session, capability, then the feature switch (404 so nothing is revealed to the unauthorised), then the
// viewer's scope. The capability check comes first so a caller without access cannot learn whether a switch is on. Responses are never cached.
export const NO_STORE = { "Cache-Control": "private, no-store" };
export const json = (body: Record<string, unknown>, status = 200) => NextResponse.json({ success: status < 400, ...body }, { status, headers: NO_STORE });

export type QualityGate = { ok: true; user: User; scope: QualityScope } | { ok: false; response: NextResponse };

export async function qualityGate(flag: QualityFlag, capability: QualityCapability): Promise<QualityGate> {
  const user = await getCurrentUser();
  if (!user || !can(user, capability)) return { ok: false, response: json({ message: "Forbidden." }, 403) };
  if (!(await qualityEnabled(flag))) return { ok: false, response: json({ message: "This feature is switched off." }, 404) };
  return { ok: true, user, scope: await qualityScope(user) };
}

export async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** ?from=&to= (YYYY-MM-DD inclusive, at most 366 days) -> half-open UTC instants [from, to + 1 day). */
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

export function pageFrom(q: URLSearchParams): { page: number; pageSize: number } | NextResponse {
  const p = q.get("page") ?? "1", s = q.get("pageSize") ?? "50";
  if (!/^\d{1,6}$/.test(p) || !/^\d{1,3}$/.test(s)) return json({ message: "page and pageSize must be positive integers." }, 422);
  const page = Number(p), pageSize = Number(s);
  if (page < 1 || pageSize < 1 || pageSize > 100) return json({ message: "page must be at least 1 and pageSize between 1 and 100." }, 422);
  return { page, pageSize };
}
