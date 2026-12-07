import { NextRequest } from "next/server";
import { getPerfConfig } from "@/lib/performance/config";
import { bbJson, requireBugBudgetViewer } from "@/lib/performance/bugBudgetApi";
import { loadBugBudgetIssue } from "@/lib/performance/bugBudgetData";

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/** One issue's detail (Momus: GET /api/bug-budget/[id], here by Jira key). Confirmed-deleted and archived issues are 404. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const gate = await requireBugBudgetViewer();
  if ("response" in gate) return gate.response;
  const { key } = await params;
  if (!ISSUE_KEY.test(key)) return bbJson({ success: false, message: "Invalid issue key." }, 400);
  try {
    const cfg = await getPerfConfig();
    const issue = await loadBugBudgetIssue(key.toUpperCase(), cfg);
    if (!issue) return bbJson({ success: false, message: "Issue not found." }, 404);
    return bbJson({ success: true, issue, jira_browse_base: cfg.jiraUrl ? `${cfg.jiraUrl.replace(/\/+$/, "")}/browse` : "" });
  } catch (error) {
    console.error("Bug budget issue failed:", error);
    return bbJson({ success: false, message: "Failed to load issue" }, 500);
  }
}
