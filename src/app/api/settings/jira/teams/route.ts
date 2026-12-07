import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import {
  fetchAtlassianTeamMembers,
  fetchAtlassianTeams,
  getJiraCreds,
} from "@/lib/performance/jira";

// Backs the "Import from Atlassian team" control in the squad roster editor.
// Without a teamId → lists the org's teams; with one → that team's members.
export async function GET(req: NextRequest) {
  const user = await requirePermission("manage_users");
  if (!user) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const creds = await getJiraCreds();
  if (!creds) {
    return NextResponse.json(
      { success: false, message: "Jira is not configured. Set credentials in Settings → General first." },
      { status: 400 }
    );
  }
  const orgId = String((await getSetting<string>("jira.org_id")) ?? "").trim();
  if (!orgId) {
    return NextResponse.json(
      {
        success: false,
        message:
          "Atlassian organization ID is not set. Copy it from your admin.atlassian.com URL (/o/{org-id}/teams) into Settings → General → Jira connection.",
      },
      { status: 400 }
    );
  }

  const teamId = req.nextUrl.searchParams.get("teamId");
  try {
    if (teamId) {
      const members = await fetchAtlassianTeamMembers(creds, orgId, teamId);
      return NextResponse.json({ success: true, members });
    }
    const teams = await fetchAtlassianTeams(creds, orgId);
    return NextResponse.json({ success: true, teams });
  } catch (error) {
    console.error("Atlassian Teams fetch failed:", error);
    return NextResponse.json(
      { success: false, message: `Atlassian request failed: ${(error as Error).message}` },
      { status: 502 }
    );
  }
}
