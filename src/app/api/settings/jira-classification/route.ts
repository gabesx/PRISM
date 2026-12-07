import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { loadClassificationOverview } from "@/lib/classification/overview";
import { PolicyError, removePolicy, savePolicy } from "@/lib/classification/policies";

export const dynamic = "force-dynamic";

// Jira issue classification overview and project policies. Administrators only (manage_settings): organisation-wide configuration. Policies only STORE
// intent; no live metric reads them, so a save changes no published number.
const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET() {
  const user = await requirePermission("manage_settings");
  if (!user) return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  try {
    return NextResponse.json({ success: true, ...(await loadClassificationOverview()) }, { headers: NO_STORE });
  } catch (error) {
    console.error("Classification overview failed:", error);
    return NextResponse.json({ success: false, message: "Could not load the classification." }, { status: 500 });
  }
}

const names = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]).map((x) => x.trim()).filter(Boolean) : null);

export async function POST(req: Request) {
  const user = await requirePermission("manage_settings");
  if (!user) return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  let body: Record<string, unknown>;
  try { body = (await req.json()) as Record<string, unknown>; } catch { return NextResponse.json({ success: false, message: "Send a JSON body." }, { status: 400 }); }
  const projectKey = typeof body.projectKey === "string" ? body.projectKey.trim() : "";
  if (!projectKey || projectKey.length > 120) return NextResponse.json({ success: false, message: "projectKey is required." }, { status: 422 });
  try {
    if (body.action === "set_project_policy") {
      const include = names(body.include ?? []), exclude = names(body.exclude ?? []);
      if (!include || !exclude) return NextResponse.json({ success: false, message: "include and exclude must be lists of issue type names." }, { status: 422 });
      const policy = await savePolicy(user.id, { projectKey, jiraProjectId: typeof body.jiraProjectId === "string" ? body.jiraProjectId : null, include, exclude });
      return NextResponse.json({ success: true, policy });
    }
    if (body.action === "remove_project_policy") {
      await removePolicy(user.id, projectKey);
      return NextResponse.json({ success: true });
    }
    return NextResponse.json({ success: false, message: "Unknown action." }, { status: 422 });
  } catch (error) {
    if (error instanceof PolicyError) return NextResponse.json({ success: false, message: error.message }, { status: error.status });
    console.error("Classification policy write failed:", error);
    return NextResponse.json({ success: false, message: "Could not save the policy." }, { status: 500 });
  }
}
