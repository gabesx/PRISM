import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { testJiraConnection } from "@/lib/performance/jira";
import { ATLASSIAN_URL_MESSAGE, isAtlassianSiteUrl } from "@/lib/performance/atlassianUrl";

/**
 * Verify Atlassian credentials against Jira's /myself endpoint. Accepts the
 * form's current (unsaved) url/username/token; a blank token falls back to
 * the saved one, matching the "leave blank to keep" semantics.
 */
export async function POST(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { url?: string; username?: string; token?: string } = {};
  try {
    body = await req.json();
  } catch {
    // fall back to saved credentials entirely
  }

  const url = (body.url ?? (await getSetting<string>("jira.url")) ?? "").trim().replace(/\/+$/, "");
  const email = (body.username ?? (await getSetting<string>("jira.username")) ?? "").trim();
  const token =
    (body.token ?? "").trim() || String((await getSetting<string>("jira.api_token")) ?? "").trim();

  if (!url || !email || !token) {
    return NextResponse.json(
      { success: false, message: "Site URL, account email, and an API token are required." },
      { status: 422 }
    );
  }

  if (!isAtlassianSiteUrl(url)) {
    return NextResponse.json({ success: false, message: ATLASSIAN_URL_MESSAGE }, { status: 422 });
  }

  try {
    const who = await testJiraConnection({ url, email, token });
    return NextResponse.json({ success: true, message: `Connected to Jira as ${who}.` });
  } catch (error) {
    return NextResponse.json(
      { success: false, message: `Connection failed: ${(error as Error).message}` },
      { status: 502 }
    );
  }
}
