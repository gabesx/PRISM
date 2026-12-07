import { NextRequest } from "next/server";
import { deliveryGate, json, readBody } from "@/lib/delivery/gate";
import { failure } from "@/lib/delivery/sources/http";
import { createMapping, deleteMapping, endMapping, mappingHistory } from "@/lib/delivery/sources/store";

export const dynamic = "force-dynamic";

/** Mapping history of one repository (visible repositories only). */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("metrics", "delivery.view");
  if (!g.ok) return g.response;
  const id = Number(req.nextUrl.searchParams.get("repositoryId"));
  if (!Number.isInteger(id) || id <= 0) return json({ message: "repositoryId is required." }, 422);
  try {
    return json({ mappings: await mappingHistory(g.scope, id) });
  } catch (e) {
    return failure(e, "load mapping history");
  }
}

/** { repositoryId, squad, effectiveFrom }: ends the previous open mapping the day before, in one transaction. */
export async function POST(req: Request) {
  const g = await deliveryGate("metrics", "delivery.configure");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request body." }, 422);
  try {
    return json({ mapping: await createMapping({ user: g.user, scope: g.scope }, body) }, 201);
  } catch (e) {
    return failure(e, "save the mapping");
  }
}

/** { id, effectiveTo? }: ends an open mapping (default today). */
export async function PATCH(req: Request) {
  const g = await deliveryGate("metrics", "delivery.configure");
  if (!g.ok) return g.response;
  const body = await readBody(req);
  if (!body) return json({ message: "Invalid request body." }, 422);
  try {
    return json({ mapping: await endMapping({ user: g.user, scope: g.scope }, body) });
  } catch (e) {
    return failure(e, "end the mapping");
  }
}

/** ?id= : deletes a mapping that has not started yet. */
export async function DELETE(req: NextRequest) {
  const g = await deliveryGate("metrics", "delivery.configure");
  if (!g.ok) return g.response;
  try {
    await deleteMapping({ user: g.user, scope: g.scope }, Number(req.nextUrl.searchParams.get("id")));
    return json({});
  } catch (e) {
    return failure(e, "delete the mapping");
  }
}
