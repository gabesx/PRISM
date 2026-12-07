import { NextRequest } from "next/server";
import { hitRateLimit } from "@/lib/rateLimit";
import { json, prismGate } from "@/lib/prism/gate";
import { failureResponse, refParam, repoParam } from "@/lib/prism/docs/http";
import { checkRepositoryLinks, withDocs } from "@/lib/prism/docs/service";

// A broken links and images check over one repository's Markdown, read with the caller's own token. It reads up to 60 documents, so it is limited
// to a few runs a minute per person. Web addresses are never followed.

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const repo = repoParam(req.nextUrl.searchParams.get("repositoryId"));
  if (!repo) return json({ message: "Not found." }, 404);
  const limited = await hitRateLimit(`prism-docs-linkcheck:${gate.user.id}`, 3, 60);
  if (!limited.allowed) return json({ message: "Too many checks. Try again in a minute." }, 429);
  const r = await withDocs(gate.user.id, "read", (c) => checkRepositoryLinks(c, repo, refParam(req.nextUrl.searchParams.get("ref"))));
  if (!r.ok) return failureResponse(r.failure);
  return json(r.value);
}
