import { NextRequest, NextResponse } from "next/server";
import { json, prismGate } from "@/lib/prism/gate";
import { exportPullRequests } from "@/lib/prism/pulls/export";
import { isListView, parseListParams } from "@/lib/prism/pulls/http";

// The list as a CSV file (?view=, ?q=, ?tab=, as for the list itself), for the repositories the signed-in person may read. Private and never cached.
export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  const view = req.nextUrl.searchParams.get("view") ?? "all";
  if (!isListView(view)) return json({ message: "Unknown view." }, 422);
  const file = await exportPullRequests(gate.user, parseListParams(view, req.nextUrl.searchParams));
  if (!file) return json({ message: "Your GitHub account is not linked, so this list cannot be exported." }, 409);
  return new NextResponse(file.csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="pull-requests-${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}
