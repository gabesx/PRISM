import type { NextResponse } from "next/server";
import { json } from "../gate";
import { SourcesError } from "./store";

export function failure(e: unknown, what: string): NextResponse {
  if (e instanceof SourcesError) return json({ message: e.message }, e.status);
  // A unique-constraint race that slipped past the lock is still a conflict, not a server error.
  if (typeof e === "object" && e && (e as { code?: string }).code === "P2002") return json({ message: "That record already exists." }, 409);
  console.error(`${what} failed:`, e);
  return json({ message: `Could not ${what}.` }, 500);
}
