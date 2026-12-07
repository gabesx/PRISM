import { deliveryGate, json, readBody } from "@/lib/delivery/gate";
import { failure } from "@/lib/delivery/sources/http";
import { seenEnvironments } from "@/lib/delivery/sources/load";
import { readEnvironmentConfig, saveEnvironmentConfig } from "@/lib/delivery/sources/store";

export const dynamic = "force-dynamic";

async function payload(scope: Parameters<typeof seenEnvironments>[0]) {
  const config = await readEnvironmentConfig();
  const seen = await seenEnvironments(scope, config);
  return { config, seen: seen.names, seenTruncated: seen.truncated };
}

export async function GET() {
  const g = await deliveryGate("metrics", "delivery.view");
  if (!g.ok) return g.response;
  try {
    return json(await payload(g.scope));
  } catch (e) {
    return failure(e, "load environment settings");
  }
}

/** { production: string[], nonProduction: string[] }. Names are never classified automatically. */
export async function PUT(req: Request) {
  const g = await deliveryGate("metrics", "delivery.configure");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request body." }, 422);
  try {
    await saveEnvironmentConfig({ user: g.user, scope: g.scope }, body);
    return json(await payload(g.scope));
  } catch (e) {
    return failure(e, "save environment settings");
  }
}
