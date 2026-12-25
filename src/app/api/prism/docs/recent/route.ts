import { NextRequest } from "next/server";
import { json, prismGate, readJson } from "@/lib/prism/gate";
import { entryTarget, listEntries, MAX_PINNED, setPinned } from "@/lib/prism/docs/entries";
import { repoParam } from "@/lib/prism/docs/http";

// The signed-in person's own list of documents: the pinned ones, then the recently opened ones. Pointers only (no GitHub call, no content); opening one asks
// GitHub again. PATCH ({ repositoryId, path, ref?, pinned }) pins or unpins a document they have opened; it cannot add one.
export async function GET() {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  return json({ items: await listEntries(gate.user.id) });
}

export async function PATCH(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const body = await readJson(req);
  const target = body && entryTarget(body, repoParam(typeof body.repositoryId === "string" ? body.repositoryId : null));
  if (!target || typeof body.pinned !== "boolean") return json({ message: "Invalid request." }, 400);
  const r = await setPinned(gate.user.id, target, body.pinned);
  if (r === "too_many") return json({ message: `You can pin up to ${MAX_PINNED} documents. Unpin one first.` }, 409);
  return r === "ok" ? json({ pinned: body.pinned }) : json({ message: "Open the document again, then pin it." }, 404);
}
