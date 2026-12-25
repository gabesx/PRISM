import type { NextRequest } from "next/server";
import { json, prismGate } from "@/lib/prism/gate";
import { quickSearch } from "@/lib/prism/pulls/quickSearch";

// The quick switcher (Ctrl/Cmd+K): pull requests by number or title, from the repositories I may read. Needs prism_access.
export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  return json({ pullRequests: await quickSearch(gate.user, req.nextUrl.searchParams.get("q") ?? "") });
}
