import { NextRequest, NextResponse } from "next/server";
import { json, prismGate } from "@/lib/prism/gate";
import { failureResponse, refParam, repoParam } from "@/lib/prism/docs/http";
import { checkDocPath, readBinaryFile, withDocs } from "@/lib/prism/docs/service";

// A picture or PDF opened from the file list, read with the caller's own token. Only those kinds are served here (text is /document); anything
// else is a 415 before GitHub is asked. Never cached (a private repository's file must not sit in a shared or browser cache). A picture is
// sandboxed (an SVG opened directly runs no script); a PDF is left to the browser's own PDF viewer, which does not work under a sandbox.

const MAX_FILE_BYTES = 20_000_000;

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const q = req.nextUrl.searchParams;
  const repo = repoParam(q.get("repositoryId"));
  if (!repo) return json({ message: "Not found." }, 404);
  const file = checkDocPath(q.get("path"));
  if (!file.ok) return json({ message: file.error === "unsupported" ? "That file type cannot be previewed." : "Not found." }, file.error === "unsupported" ? 415 : 404);
  if (file.kind !== "image" && file.kind !== "pdf") return json({ message: "Use the document endpoint for text files." }, 415);
  const r = await withDocs(gate.user.id, "read", (c) => readBinaryFile(c, repo, file.path, refParam(q.get("ref")), MAX_FILE_BYTES));
  if (!r.ok) return failureResponse(r.failure);
  if (!r.value) return json({ message: "Not found." }, 404);
  const name = file.path.slice(file.path.lastIndexOf("/") + 1).replace(/[^\w.-]+/g, "_");
  return new NextResponse(new Uint8Array(r.value.bytes), {
    status: 200,
    headers: {
      "Content-Type": r.value.contentType,
      "Content-Length": String(r.value.bytes.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      ...(r.value.kind === "image" ? { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" } : {}),
      "Content-Disposition": `inline; filename="${name}"`,
    },
  });
}
