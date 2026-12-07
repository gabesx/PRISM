import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { setExecutor } from "@/lib/prism/pulls/executor";

// Set or clear the executor of a pull request (a dashboard-only mapping, nothing is sent to GitHub). Needs prism_access; the pull request must be in a
// repository the caller holds an active grant on (otherwise 404, as for a pull request that does not exist), and the executor must hold one too.
export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const id = parseId((await ctx.params).id);
  if (id === null) return json({ message: "Not found." }, 404);
  const body = await readJson(req);
  if (!body || !("userId" in body)) return json({ message: "userId is required (a user id, or null to clear)." }, 422);
  const userId = body.userId === null ? null : parseId(body.userId);
  if (body.userId !== null && userId === null) return json({ message: "userId must be a user id or null." }, 422);
  const r = await setExecutor(gate.user.id, id, userId);
  if (r.ok) return json({ executor: r.executor, changed: r.changed });
  if (r.reason === "not_eligible") return json({ message: "That person does not have access to this repository." }, 409);
  return json({ message: "Not found." }, 404);
}
