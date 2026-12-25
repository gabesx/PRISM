import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { requestOriginAllowed } from "@/lib/prism/origin";
import { json, prismGate } from "@/lib/prism/gate";
import { loadDocsAuthConfig } from "@/lib/prism/docs/credentials";
import { connectionState, deleteConnection } from "@/lib/prism/docs/connection";
import { docsScope } from "@/lib/prism/docs/service";

// The caller's own GitHub connection for GitHub Docs: whether Docs is set up, whether they are connected, and disconnecting. Never returns a token.

export async function GET() {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const [scope, conn] = await Promise.all([docsScope(), connectionState(gate.user.id)]);
  return json({ configured: scope !== null, connection: conn });
}

export async function DELETE(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  if (!requestOriginAllowed(req.headers)) return json({ message: "Forbidden." }, 403);
  const cfg = await loadDocsAuthConfig();
  const { removed, revoked } = await deleteConnection(gate.user.id, cfg.ok ? cfg.config : null);
  if (removed) await prisma.auditLog.create({ data: { userId: gate.user.id, action: "prism.github_docs_disconnected", details: "{}" } });
  return json({ disconnected: removed, revoked }); // revoked: false = GitHub did not confirm it; the person can still remove the access there
}
