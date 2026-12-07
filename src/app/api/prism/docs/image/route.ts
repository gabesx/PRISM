import { NextRequest, NextResponse } from "next/server";
import { json, prismGate } from "@/lib/prism/gate";
import { failureResponse, refParam, repoParam } from "@/lib/prism/docs/http";
import { checkDocPath, readEmbeddedImage, withDocs } from "@/lib/prism/docs/service";
import { safeRepoPath } from "@/lib/prism/docs/paths";

// A repository image, for a document that embeds it. Scoped to the (document, image) pair: the document is read with the caller's own token and
// the image is served only if that document references it. Anything else (a direct link to some other file) is a plain 404. SVG is sandboxed.

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const q = req.nextUrl.searchParams;
  const repo = repoParam(q.get("repositoryId"));
  const doc = checkDocPath(q.get("doc"));
  const image = safeRepoPath(q.get("path"));
  if (!repo || !doc.ok || !image) return json({ message: "Not found." }, 404);
  const r = await withDocs(gate.user.id, "read", (c) => readEmbeddedImage(c, repo, doc.path, image, refParam(q.get("ref"))));
  if (!r.ok) return failureResponse(r.failure);
  if (!r.value) return json({ message: "Not found." }, 404);
  return new NextResponse(new Uint8Array(r.value.bytes), {
    status: 200,
    headers: {
      "Content-Type": r.value.contentType,
      "Content-Length": String(r.value.bytes.length),
      "Cache-Control": "private, no-store", // a private repository's picture must not sit in a shared or browser cache
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", // an SVG opened directly runs no script
      "Content-Disposition": "inline",
    },
  });
}
