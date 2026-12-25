import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { healthSnapshot } from "@/lib/prism/installations";
import { retryFailed } from "@/lib/prism/sync/retry";
import { hitRateLimit } from "@/lib/rateLimit";

// Try again what was given up on after repeated failures: of one repository ({ repositoryId }), or everything ({}), failed webhook deliveries included.
// It only puts the work back in line; the minute pass does it, so the numbers say what was put back, not what succeeded. Needs prism_manage.

export async function POST(req: NextRequest) {
  const gate = await prismGate("prism_manage");
  if (!gate.ok) return gate.response;
  const body = await readJson(req);
  if (!body) return json({ message: "The request must be a JSON object." }, 422);
  const repositoryId = body.repositoryId === undefined ? null : parseId(body.repositoryId);
  // An id that was sent but cannot be read must not turn into "all of them".
  if (body.repositoryId !== undefined && repositoryId === null) return json({ message: "repositoryId must be a positive number." }, 422);
  const limited = await hitRateLimit(`prism-sync-retry:${gate.user.id}`, 10, 300);
  if (!limited.allowed) return json({ message: "Too many retries. Try again in a few minutes." }, 429);
  const r = await retryFailed(repositoryId);
  if (r.status === "unavailable") return r.reason === "sync_off" ? json({ message: "Pull request sync is switched off." }, 409) : json({ message: "Not found." }, 404);
  return json({ pullRequests: r.pullRequests, deliveries: r.deliveries, health: await healthSnapshot() });
}
