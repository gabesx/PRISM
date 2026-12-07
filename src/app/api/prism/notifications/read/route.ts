import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { markNotificationsRead } from "@/lib/prism/pulls/notifications";

// Mark my notifications as read: `{ all: true }` or `{ ids: [..] }`. Someone else's ids are ignored. Needs prism_access.
export async function POST(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const body = await readJson(req);
  if (!body) return json({ message: "Invalid request." }, 400);
  if (body.all === true) return json({ changed: await markNotificationsRead(gate.user, { all: true }) });
  if (!Array.isArray(body.ids)) return json({ message: "Send { all: true } or { ids: [..] }." }, 422);
  const ids = body.ids.map(parseId);
  if (ids.some((i) => i === null)) return json({ message: "ids must be notification ids." }, 422);
  return json({ changed: await markNotificationsRead(gate.user, { ids: ids as number[] }) });
}
