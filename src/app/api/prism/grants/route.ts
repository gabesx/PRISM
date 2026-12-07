import { NextRequest } from "next/server";
import { GRANT_LEVELS, type GrantLevel } from "@/lib/prism/constants";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { addGrant, listGrants, revokeGrant } from "@/lib/prism/grants";

// Repository grants (prism_manage). A grant is what lets a person open a repository; the person also needs the prism_access capability.
// Repositories and people are named by internal id only.

export async function GET() {
  const gate = await prismGate("prism_manage", { requireEnabled: false });
  if (!gate.ok) return gate.response;
  return json({ grants: await listGrants() });
}

export async function POST(req: NextRequest) {
  const gate = await prismGate("prism_manage");
  if (!gate.ok) return gate.response;
  const body = await readJson(req);
  const userId = parseId(body?.userId);
  const repositoryId = parseId(body?.repositoryId);
  const level = body?.level;
  if (userId === null || repositoryId === null || typeof level !== "string" || !(GRANT_LEVELS as readonly string[]).includes(level)) {
    return json({ message: "userId, repositoryId and level (viewer or commenter) are required." }, 422);
  }
  const r = await addGrant({ userId, repositoryId, level: level as GrantLevel, actorId: gate.user.id });
  if (r.ok) return json({ id: r.id, changed: r.changed }, r.changed === "added" ? 201 : 200);
  if (r.reason === "repository_not_onboarded") return json({ message: "The repository must be onboarded first." }, 409);
  return json({ message: "Not found." }, 404);
}

export async function DELETE(req: NextRequest) {
  const gate = await prismGate("prism_manage");
  if (!gate.ok) return gate.response;
  const id = parseId(req.nextUrl.searchParams.get("id"));
  if (id === null) return json({ message: "id is required." }, 422);
  return (await revokeGrant(id, gate.user.id)) ? json({}) : json({ message: "Not found." }, 404);
}
