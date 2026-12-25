import { NextRequest } from "next/server";
import { json, parseId, prismGate, readJson } from "@/lib/prism/gate";
import { deleteNote, editNote, setNoteResolved, type NoteResult } from "@/lib/prism/pulls/notes";

// Edit (PATCH { body }) or delete (DELETE) your own dashboard comment, or resolve or reopen a thread (PATCH { resolved }). Only in this dashboard: nothing is sent to GitHub.
type Ctx = { params: Promise<{ id: string; noteId: string }> };
const reply = (r: NoteResult) => (r.ok ? json({ id: r.id }) : json({ message: r.message }, r.reason === "not_found" ? 404 : r.reason === "forbidden" ? 403 : 422));

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const gate = await prismGate("prism_comment");
  if (!gate.ok) return gate.response;
  const p = await ctx.params;
  const id = parseId(p.id);
  const noteId = parseId(p.noteId);
  if (id === null || noteId === null) return json({ message: "Not found." }, 404);
  const body = await readJson(req);
  if (!body) return json({ message: "Invalid request." }, 400);
  if (typeof body.resolved === "boolean") return reply(await setNoteResolved(gate.user, id, noteId, body.resolved));
  return reply(await editNote(gate.user, id, noteId, body.body));
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const p = await ctx.params;
  const id = parseId(p.id);
  const noteId = parseId(p.noteId);
  if (id === null || noteId === null) return json({ message: "Not found." }, 404);
  return reply(await deleteNote(gate.user, id, noteId));
}
