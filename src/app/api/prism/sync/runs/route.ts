import { NextRequest } from "next/server";
import { json, parseId, prismGate } from "@/lib/prism/gate";
import { listSyncRuns } from "@/lib/prism/sync/runs";

// The history of synchronisation passes (kept 30 days), newest first, optionally of one repository. Database only. Needs prism_manage.

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_manage");
  if (!gate.ok) return gate.response;
  const numbers: { repositoryId?: number; beforeId?: number; limit?: number } = {};
  for (const key of ["repositoryId", "beforeId", "limit"] as const) {
    const raw = req.nextUrl.searchParams.get(key);
    if (raw === null) continue;
    const n = parseId(raw);
    if (n === null) return json({ message: `${key} must be a positive number.` }, 422);
    numbers[key] = n;
  }
  return json(await listSyncRuns({ ...numbers, limit: Math.min(numbers.limit ?? DEFAULT_LIMIT, MAX_LIMIT) }));
}
