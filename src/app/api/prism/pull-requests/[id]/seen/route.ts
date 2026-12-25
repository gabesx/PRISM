import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { markSeen } from "@/lib/prism/pulls/seen";

// The signed-in person's own "I have seen this version" mark ({ updatedAt }: the timestamp the page showed). It says nothing to anyone else.
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const id = parseId((await ctx.params).id);
  if (id === null) return json({ message: "Not found." }, 404);
  const raw = (await readJson(req))?.updatedAt;
  const at = typeof raw === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(raw) ? new Date(raw) : null;
  if (!at || Number.isNaN(at.getTime())) return json({ message: "updatedAt must be a time." }, 422);
  const r = await markSeen(gate.user.id, id, at);
  return r ? json(r) : json({ message: "Not found." }, 404);
}
