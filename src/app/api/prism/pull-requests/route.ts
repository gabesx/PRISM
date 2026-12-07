import { NextRequest } from "next/server";
import { json, prismGate } from "@/lib/prism/gate";
import { listPullRequests, type ListView } from "@/lib/prism/pulls/list";
import { parseListParams, serializeResult } from "@/lib/prism/pulls/http";

// The pull request list (and, with ?view=, the personal views), counts and freshness, for repositories the signed-in person has a grant on. The gate
// checks the capability; listPullRequests constrains every query to the person's granted repositories. Private and never cached.

const VIEWS: readonly ListView[] = ["all", "authored", "assigned", "review-requests"];

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const v = req.nextUrl.searchParams.get("view") ?? "all";
  if (!(VIEWS as readonly string[]).includes(v)) return json({ message: "Unknown view." }, 422);
  const result = await listPullRequests(gate.user, parseListParams(v as ListView, req.nextUrl.searchParams));
  return json(serializeResult(result) as unknown as Record<string, unknown>);
}
