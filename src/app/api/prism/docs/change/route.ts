import { NextRequest } from "next/server";
import { json, prismGate } from "@/lib/prism/gate";
import { COMMIT_SHA } from "@/lib/prism/docs/github";
import { failureResponse, repoParam } from "@/lib/prism/docs/http";
import { checkDocPath, readChange, withDocs } from "@/lib/prism/docs/service";
import { parsePatch } from "@/lib/prism/pulls/diff";

// What one commit changed in one document, compared with the version before it, read with the caller's own token. `lines` is null when GitHub offers no text
// comparison (a picture, or a very large change).
export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const q = req.nextUrl.searchParams;
  const repo = repoParam(q.get("repositoryId"));
  const doc = checkDocPath(q.get("path"));
  const sha = q.get("sha") ?? "";
  if (!repo || !doc.ok || !COMMIT_SHA.test(sha)) return json({ message: "Not found." }, 404);
  const r = await withDocs(gate.user.id, "read", (c) => readChange(c, repo, doc.path, sha));
  if (!r.ok) return failureResponse(r.failure);
  if (!r.value) return json({ message: "GitHub does not list this file in that commit." }, 404);
  const { patch, ...change } = r.value;
  const parsed = patch === null ? null : parsePatch(patch);
  return json({ ...change, lines: parsed && !parsed.malformed ? parsed.lines : null, truncated: parsed?.truncated ?? false });
}
