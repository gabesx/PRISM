import type { NextResponse } from "next/server";
import { json } from "../gate";
import { isGithubId } from "../constants";
import type { DocsFailure } from "./service";

export const repoParam = (v: string | null): string | null => (isGithubId(v) ? v : null);

/** The optional `ref` (branch) query value: null when absent or empty; its validity is checked where it is used. */
export const refParam = (v: string | null): string | null => (v ? v : null);

export function failureResponse(f: DocsFailure): NextResponse {
  const res = json({ message: f.message, code: f.code, ...(f.retryAfterSeconds ? { retryAfterSeconds: f.retryAfterSeconds } : {}) }, f.status);
  if (f.retryAfterSeconds) res.headers.set("Retry-After", String(f.retryAfterSeconds));
  return res;
}
