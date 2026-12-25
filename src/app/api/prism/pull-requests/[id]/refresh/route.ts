import { after, NextRequest } from "next/server";
import { json, parseId, prismGate } from "@/lib/prism/gate";
import { findAuthorised } from "@/lib/prism/pulls/authorised";
import { requestRefresh } from "@/lib/prism/sync/refresh";
import { syncMinuteTick } from "@/lib/prism/sync/tick";

// Read one pull request again from GitHub, ahead of the queue. The person must be able to open it; how often it can be asked for is decided by requestRefresh.
const UNAVAILABLE = { sync_off: "Synchronisation is switched off.", paused: "GitHub asked PRISM to wait. It resumes automatically.", not_found: "This pull request is no longer synchronised." } as const;

export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const id = parseId((await ctx.params).id);
  const pr = id === null ? null : await findAuthorised(gate.user.id, id, { select: { repositoryId: true, number: true } });
  if (!pr) return json({ message: "Not found." }, 404);
  const r = await requestRefresh(pr.repositoryId, pr.number);
  if (r.status === "unavailable") return json({ message: UNAVAILABLE[r.reason] }, 409);
  if (r.status === "cooldown") return json({ message: `Refreshed a moment ago. Try again in ${r.retryAfterSeconds} second${r.retryAfterSeconds === 1 ? "" : "s"}.` }, 429);
  // The queue is durable: if this run does not happen, the next minute's does the work.
  after(() => syncMinuteTick().then(() => undefined, () => undefined));
  return json({ status: "queued" }, 202);
}
