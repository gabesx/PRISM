import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { deleteExecutorPerson, PERSON_ERRORS, updateExecutorPerson } from "@/lib/prism/pulls/executorPeople";

// Rename, link/unlink ({ name?, userId? }) or delete a person on the executors list. Needs prism_manage.
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await prismGate("prism_manage", { requireEnabled: false });
  if (!gate.ok) return gate.response;
  const id = parseId((await ctx.params).id);
  if (id === null) return json({ message: "Not found." }, 404);
  const body = await readJson(req);
  if (!body) return json({ message: "Send a JSON object." }, 400);
  if (body.name !== undefined && typeof body.name !== "string") return json({ message: "name must be text." }, 422);
  let userId: number | null | undefined;
  if ("userId" in body) {
    userId = body.userId === null ? null : parseId(body.userId);
    if (userId === null && body.userId !== null) return json({ message: "userId must be a user id or null." }, 422);
  }
  if (body.name === undefined && userId === undefined) return json({ message: "Nothing to change." }, 422);
  const r = await updateExecutorPerson(gate.user.id, id, { name: body.name as string | undefined, userId });
  if (r.ok) return json({ person: r.person });
  const [message, status] = PERSON_ERRORS[r.reason];
  return json({ message }, status);
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await prismGate("prism_manage", { requireEnabled: false });
  if (!gate.ok) return gate.response;
  const id = parseId((await ctx.params).id);
  if (id === null) return json({ message: "Not found." }, 404);
  const r = await deleteExecutorPerson(gate.user.id, id);
  if (r === "ok") return json({});
  if (r === "in_use") return json({ message: "This person is the executor of pull requests. Reassign those first." }, 409);
  return json({ message: "Not found." }, 404);
}
