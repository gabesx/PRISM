import { deliveryGate, json, readBody } from "@/lib/delivery/gate";
import { failure } from "@/lib/delivery/sources/http";
import { createLink, deleteLink } from "@/lib/delivery/sources/store";

export const dynamic = "force-dynamic";

/** { incidentId, deploymentId, evidence: "explicit_link" } */
export async function POST(req: Request) {
  const g = await deliveryGate("metrics", "delivery.configure");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request body." }, 422);
  try {
    return json({ link: await createLink({ user: g.user, scope: g.scope }, body) }, 201);
  } catch (e) {
    return failure(e, "link the deployment");
  }
}

/** { incidentId, deploymentId } removes an explicit link made here. */
export async function DELETE(req: Request) {
  const g = await deliveryGate("metrics", "delivery.configure");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request body." }, 422);
  try {
    await deleteLink({ user: g.user, scope: g.scope }, body);
    return json({});
  } catch (e) {
    return failure(e, "remove the link");
  }
}
