import { NextResponse } from "next/server";
import { RoleError } from "./store";

// Shared response helpers for the roles routes (route files may only export HTTP handlers, so they live here). Never cached.
export const NO_STORE = { "Cache-Control": "private, no-store" };
export const json = (body: Record<string, unknown>, status = 200) => NextResponse.json({ success: status < 400, ...body }, { status, headers: NO_STORE });

export function failure(e: unknown, what: string): NextResponse {
  if (e instanceof RoleError) return json({ message: e.message }, e.status);
  console.error(`[roles] ${what} failed:`, e instanceof Error ? e.message : "unknown error");
  return json({ message: `Could not ${what}.` }, 500);
}
