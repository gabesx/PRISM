import { NextResponse } from "next/server";
import type { User } from "@prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { hasCapability } from "./access";
import type { GrantLevel, PrismCapability } from "./constants";
import { prismEnabled } from "./flags";
import { grantLevelFor } from "./scope";

// The one front door for every PRISM API route (and the PRISM pages). The order is fixed, so an unauthorised caller learns nothing:
//   1. a session                        -> 401
//   2. the global capability            -> 403
//   3. the feature switch (prism.enabled) -> 404 (skipped only by the routes an administrator needs in order to switch it on)
//   4. for a repository route: the repository is onboarded and its installation active (scope.ts, default deny) -> 404 (its existence is not revealed)
//   5. for commenting: the `commenter` level (the capability prism_comment is step 2)
// The repository comes from an internal id, never from an owner/name sent by the client, and `prism_manage` never satisfies step 4.

const NO_STORE = { "Cache-Control": "private, no-store" };
export const json = (body: Record<string, unknown>, status = 200) => NextResponse.json({ success: status < 400, ...body }, { status, headers: NO_STORE });

export type PrismGate = { ok: true; user: User; level: GrantLevel | null } | { ok: false; response: NextResponse };

export async function prismGate(
  capability: PrismCapability,
  opts: { repositoryId?: number; need?: GrantLevel; requireEnabled?: boolean } = {}
): Promise<PrismGate> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, response: json({ message: "Unauthenticated." }, 401) };
  if (!hasCapability(user, capability)) return { ok: false, response: json({ message: "Forbidden." }, 403) };
  if (opts.requireEnabled !== false && !(await prismEnabled())) return { ok: false, response: json({ message: "This feature is switched off." }, 404) };
  let level: GrantLevel | null = null;
  if (opts.repositoryId !== undefined) {
    level = await grantLevelFor(user.id, opts.repositoryId);
    if (level === null) return { ok: false, response: json({ message: "Not found." }, 404) };
    if (opts.need === "commenter" && level !== "commenter") return { ok: false, response: json({ message: "Forbidden." }, 403) };
  }
  return { ok: true, user, level };
}

/** Parses a positive integer id from a route or query value; null when it is anything else. */
export function parseId(v: unknown): number | null {
  const n = typeof v === "string" && /^[0-9]{1,9}$/.test(v) ? Number(v) : typeof v === "number" && Number.isInteger(v) ? v : NaN;
  return Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The signed-in person for a PRISM PAGE, or null when they may not use PRISM right now (no session, no `prism_access`, or the feature switched off).
 * The PRISM layout makes the same checks, but Next.js does not re-run a layout on a client-side navigation, so every page must make them itself
 * before it reads anything: otherwise a revoked capability, or an administrator switching PRISM off, would not take effect in a tab that is already open.
 */
export async function prismPageUser(): Promise<User | null> {
  const user = await getCurrentUser();
  if (!user || !hasCapability(user, "prism_access")) return null;
  if (!(await prismEnabled())) return null;
  return user;
}
