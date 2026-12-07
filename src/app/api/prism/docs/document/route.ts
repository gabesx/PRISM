import { NextRequest } from "next/server";
import { json, prismGate } from "@/lib/prism/gate";
import { failureResponse, refParam, repoParam } from "@/lib/prism/docs/http";
import { checkDocPath, readDocument, withDocs } from "@/lib/prism/docs/service";

// One Markdown document (source text), read with the caller's own token. The Markdown-only rule is enforced HERE, before GitHub is asked: any
// other file type is refused no matter what the page showed.

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const repo = repoParam(req.nextUrl.searchParams.get("repositoryId"));
  if (!repo) return json({ message: "Not found." }, 404);
  const path = checkDocPath(req.nextUrl.searchParams.get("path"));
  if (!path.ok) return json({ message: path.error === "not_markdown" ? "Only Markdown (.md) documents can be previewed." : "Not found." }, path.error === "not_markdown" ? 415 : 404);
  const r = await withDocs(gate.user.id, "read", (c) => readDocument(c, repo, path.path, refParam(req.nextUrl.searchParams.get("ref"))));
  if (!r.ok) return failureResponse(r.failure);
  return json({ repository: { id: r.value.repository.id, fullName: r.value.repository.fullName, defaultBranch: r.value.repository.defaultBranch }, branch: r.value.branch, path: path.path, markdown: r.value.markdown });
}
