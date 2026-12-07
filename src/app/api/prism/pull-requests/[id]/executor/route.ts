import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { setExecutor } from "@/lib/prism/pulls/executor";

// Set or clear the executor of a pull request (a dashboard-only mapping, nothing is sent to GitHub). Needs prism_access; the pull request must be in a
// repository the caller holds an active grant on (otherwise 404, as for a pull request that does not exist), and the executor must be on the Settings > Users list.
export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const id = parseId((await ctx.params).id);
  if (id === null) return json({ message: "Not found." }, 404);
  const body = await readJson(req);
  if (!body || !("personId" in body)) return json({ message: "personId is required (an executor id, or null to clear)." }, 422);
  const personId = body.personId === null ? null : parseId(body.personId);
  if (body.personId !== null && personId === null) return json({ message: "personId must be an executor id or null." }, 422);
  const r = await setExecutor(gate.user.id, id, personId);
  if (r.ok) return json({ executor: r.executor, changed: r.changed });
  if (r.reason === "not_eligible") return json({ message: "That person is not on the executors list." }, 409);
  return json({ message: "Not found." }, 404);
}
