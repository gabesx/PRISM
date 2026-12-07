import { NextRequest } from "next/server";
import { json, prismGate } from "@/lib/prism/gate";
import { failureResponse, repoParam } from "@/lib/prism/docs/http";
import { readBranches, withDocs } from "@/lib/prism/docs/service";

// The branches of one repository that the caller's own GitHub token can see (default branch first), for the branch picker. Read-only.

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const repo = repoParam(req.nextUrl.searchParams.get("repositoryId"));
  if (!repo) return json({ message: "Not found." }, 404);
  const r = await withDocs(gate.user.id, "read", (c) => readBranches(c, repo));
  if (!r.ok) return failureResponse(r.failure);
  return json({ defaultBranch: r.value.repository.defaultBranch, branches: r.value.branches, complete: r.value.complete });
}
