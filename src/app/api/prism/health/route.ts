import { hitRateLimit } from "@/lib/rateLimit";
import { json, prismGate } from "@/lib/prism/gate";
import { healthSnapshot, runReconciliationFromEnv } from "@/lib/prism/installations";
import { sweepInbox } from "@/lib/prism/process";

// Connection health. GET reads the database only (no GitHub call). POST runs a check now: drains the inbox and reconciles installations and
// repositories with GitHub (read-only), then returns the fresh snapshot. Needs prism_manage.

export async function GET() {
  const gate = await prismGate("prism_manage", { requireEnabled: false });
  if (!gate.ok) return gate.response;
  return json({ health: await healthSnapshot() });
}

export async function POST() {
  const gate = await prismGate("prism_manage");
  if (!gate.ok) return gate.response;
  const limited = await hitRateLimit(`prism-check:${gate.user.id}`, 6, 300);
  if (!limited.allowed) return json({ message: "Too many checks. Try again in a few minutes." }, 429);
  await sweepInbox().catch(() => undefined);
  const reconcile = await runReconciliationFromEnv().catch(() => ({ ok: false, error: "error" as string | null, installations: 0, failed: 0 }));
  return json({ reconcile: { ok: reconcile.ok, error: reconcile.error }, health: await healthSnapshot() });
}
