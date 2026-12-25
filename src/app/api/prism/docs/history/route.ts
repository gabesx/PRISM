import { NextRequest } from "next/server";
import { json, prismGate } from "@/lib/prism/gate";
import { failureResponse, refParam, repoParam } from "@/lib/prism/docs/http";
import { checkDocPath, readHistory, withDocs } from "@/lib/prism/docs/service";

// The versions of one document (the commits that touched it, newest first, 20 a page), read with the caller's own token.
export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const q = req.nextUrl.searchParams;
  const repo = repoParam(q.get("repositoryId"));
  const doc = checkDocPath(q.get("path"));
  const page = q.get("page") ?? "1";
  if (!repo || !doc.ok) return json({ message: "Not found." }, 404);
  if (!/^[1-9]\d{0,2}$/.test(page)) return json({ message: "Invalid page." }, 400);
  const r = await withDocs(gate.user.id, "read", (c) => readHistory(c, repo, doc.path, refParam(q.get("ref")), Number(page)));
  return r.ok ? json(r.value) : failureResponse(r.failure);
}
