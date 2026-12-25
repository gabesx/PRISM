import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { deleteSavedView, SAVED_VIEW_STATUS, updateSavedView } from "@/lib/prism/pulls/savedViews";

// Rename or (un)pin ({ name?, pinned? }), or delete, one of the signed-in person's own saved views. Anyone else's is 404.
type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const id = parseId((await ctx.params).id);
  if (id === null) return json({ message: "Not found." }, 404);
  const body = await readJson(req);
  if (!body) return json({ message: "Invalid request." }, 400);
  const r = await updateSavedView(gate.user.id, id, body);
  return r.ok ? json({ view: r.view }) : json({ message: r.message }, SAVED_VIEW_STATUS[r.reason]);
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const id = parseId((await ctx.params).id);
  return id !== null && (await deleteSavedView(gate.user.id, id)) ? json({}) : json({ message: "Not found." }, 404);
}
