import { hitRateLimit } from "@/lib/rateLimit";
import { json, prismGate } from "@/lib/prism/gate";
import { healthSnapshot } from "@/lib/prism/installations";
import { syncHourlyTick } from "@/lib/prism/sync/tick";

// Manual pull request sync: runs one pass of the hourly job now (backfill step / incremental / sweep, then the queue). A backfill is resumable
// and bounded per pass, so the caller may need to post again until every repository reports its backfill complete. Needs prism_manage.

export async function POST() {
  const gate = await prismGate("prism_manage");
  if (!gate.ok) return gate.response;
  const limited = await hitRateLimit(`prism-sync:${gate.user.id}`, 30, 300);
  if (!limited.allowed) return json({ message: "Too many syncs. Try again in a few minutes." }, 429);
  const result = await syncHourlyTick().catch(() => null);
  if (!result) return json({ message: "Sync is off or the GitHub App credentials are not usable." }, 409);
  return json({ result, health: await healthSnapshot() });
}
