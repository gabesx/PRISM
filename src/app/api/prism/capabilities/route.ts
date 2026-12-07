import { NextRequest } from "next/server";
import { ASSIGNABLE_CAPABILITIES, type AssignableCapability } from "@/lib/prism/constants";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { listCapabilityUsers, setCapability } from "@/lib/prism/grants";

// Who holds the global PRISM capabilities prism_access / prism_comment (prism_manage is the Admin role's and is not set here). A capability alone
// opens no repository: grants are separate.

export async function GET() {
  const gate = await prismGate("prism_manage", { requireEnabled: false });
  if (!gate.ok) return gate.response;
  return json({ users: await listCapabilityUsers() });
}

export async function PUT(req: NextRequest) {
  const gate = await prismGate("prism_manage");
  if (!gate.ok) return gate.response;
  const body = await readJson(req);
  const userId = parseId(body?.userId);
  const capability = body?.capability;
  if (userId === null || typeof capability !== "string" || !(ASSIGNABLE_CAPABILITIES as readonly string[]).includes(capability) || typeof body?.enabled !== "boolean") {
    return json({ message: "userId, capability (prism_access or prism_comment) and enabled are required." }, 422);
  }
  const r = await setCapability({ userId, capability: capability as AssignableCapability, enabled: body.enabled, actorId: gate.user.id });
  return r === "ok" ? json({}) : json({ message: "Not found." }, 404);
}
