import { NextRequest } from "next/server";
import { json, prismGate, readJson } from "@/lib/prism/gate";
import { createSavedView, listSavedViews, SAVED_VIEW_STATUS } from "@/lib/prism/pulls/savedViews";

// The signed-in person's own saved views: list them, or save one ({ name, view, tab, query, pinned }).
export async function GET() {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  return json({ views: await listSavedViews(gate.user.id) });
}

export async function POST(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const body = await readJson(req);
  if (!body) return json({ message: "Invalid request." }, 400);
  const r = await createSavedView(gate.user.id, body);
  return r.ok ? json({ view: r.view }, 201) : json({ message: r.message }, SAVED_VIEW_STATUS[r.reason]);
}
