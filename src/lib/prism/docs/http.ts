import type { NextResponse } from "next/server";
import { json } from "../gate";
import { isGithubId } from "../constants";
import type { DocsFailure } from "./service";

export const repoParam = (v: string | null): string | null => (isGithubId(v) ? v : null);

export function failureResponse(f: DocsFailure): NextResponse {
  const res = json({ message: f.message, code: f.code, ...(f.retryAfterSeconds ? { retryAfterSeconds: f.retryAfterSeconds } : {}) }, f.status);
  if (f.retryAfterSeconds) res.headers.set("Retry-After", String(f.retryAfterSeconds));
  return res;
}
