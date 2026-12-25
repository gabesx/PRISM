import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { createExecutorPerson, PERSON_ERRORS } from "@/lib/prism/pulls/executorPeople";

// Add a person to the executors list (Settings > Users): free text ({ name }) or an account ({ userId }). Needs prism_manage.
export async function POST(req: NextRequest) {
  const gate = await prismGate("prism_manage", { requireEnabled: false });
  if (!gate.ok) return gate.response;
  const body = await readJson(req);
  if (!body) return json({ message: "Send a JSON object." }, 400);
  if (body.name !== undefined && typeof body.name !== "string") return json({ message: "name must be text." }, 422);
  const userId = body.userId === undefined || body.userId === null ? null : parseId(body.userId);
  if (body.userId !== undefined && body.userId !== null && userId === null) return json({ message: "userId must be a user id." }, 422);
  const r = await createExecutorPerson(gate.user.id, { name: body.name as string | undefined, userId });
  if (r.ok) return json({ person: r.person }, 201);
  const [message, status] = PERSON_ERRORS[r.reason];
  return json({ message }, status);
}
