import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { createNote } from "@/lib/prism/pulls/notes";

// Add a dashboard comment (or a reply with `parentId`, or a comment on a diff line with `location: { path, line, side }`) to a pull request. Only in this dashboard: nothing is sent to GitHub. Needs the prism_comment
// capability and a `commenter` grant on the pull request's repository (a pull request the caller may not open is 404, as for one that does not exist).
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = await prismGate("prism_comment");
  if (!gate.ok) return gate.response;
  const id = parseId((await ctx.params).id);
  if (id === null) return json({ message: "Not found." }, 404);
  const body = await readJson(req);
  if (!body) return json({ message: "Invalid request." }, 400);
  const parentId = body.parentId === undefined || body.parentId === null ? null : parseId(body.parentId);
  if (body.parentId !== undefined && body.parentId !== null && parentId === null) return json({ message: "parentId must be a comment id." }, 422);
  const r = await createNote(gate.user, id, body.body, parentId, body.location ?? null);
  if (r.ok) return json({ id: r.id }, 201);
  return json({ message: r.message }, r.reason === "not_found" ? 404 : r.reason === "forbidden" ? 403 : 422);
}
