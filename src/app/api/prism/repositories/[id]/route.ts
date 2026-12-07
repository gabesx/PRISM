import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { setRepositoryStatus } from "@/lib/prism/repositories";

// Onboard or disable one repository, by its internal id. The status moves only along the allowed transitions (see repositories.ts).

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await prismGate("prism_manage");
  if (!gate.ok) return gate.response;
  const id = parseId((await ctx.params).id);
  if (id === null) return json({ message: "Not found." }, 404);
  const body = await readJson(req);
  const to = body?.status;
  if (to !== "onboarded" && to !== "disabled") return json({ message: "status must be onboarded or disabled." }, 422);
  const r = await setRepositoryStatus(id, to, gate.user.id);
  if (r.ok) return json({ status: r.status });
  if (r.reason === "not_found") return json({ message: "Not found." }, 404);
  return json({ message: r.reason === "installation_inactive" ? "The installation is not active." : "That change is not allowed from the repository's current status." }, 409);
}
