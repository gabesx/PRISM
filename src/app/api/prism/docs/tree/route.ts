import { NextRequest } from "next/server";
import { json, prismGate } from "@/lib/prism/gate";
import { failureResponse, refParam, repoParam } from "@/lib/prism/docs/http";
import { readTree, withDocs } from "@/lib/prism/docs/service";

// The file tree of one repository's branch (`ref`, default: the default branch), read with the caller's own token. Every entry is returned (the All files tab); the Docs tab
// is a filter over it. A repository the person cannot read, or one outside the organisation, is a plain 404.

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const repo = repoParam(req.nextUrl.searchParams.get("repositoryId"));
  if (!repo) return json({ message: "Not found." }, 404);
  const r = await withDocs(gate.user.id, "read", (c) => readTree(c, repo, refParam(req.nextUrl.searchParams.get("ref"))));
  if (!r.ok) return failureResponse(r.failure);
  const { repository, branch, tree } = r.value;
  return json({ repository: { id: repository.id, fullName: repository.fullName, defaultBranch: repository.defaultBranch }, branch, entries: tree.entries, empty: tree.empty, truncated: tree.truncated });
}
