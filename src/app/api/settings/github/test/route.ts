import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import {
  buildGithubTokenCandidates,
  getSavedGithubTokens,
  isGithubUnauthorized,
  testGithubConnection,
} from "@/lib/scm/github";

export async function POST(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { api_url?: string; org?: string; token?: string; auth_mode?: string; oauth_token?: string } = {};
  try {
    body = await req.json();
  } catch {
    // fall back to saved credentials
  }

  const apiUrl = String(body.api_url ?? (await getSetting<string>("github.api_url")) ?? "").trim().replace(/\/+$/, "");
  const org = String(body.org ?? (await getSetting<string>("github.org")) ?? "").trim();
  const authMode = String(body.auth_mode ?? (await getSetting<string>("github.auth_mode")) ?? "pat")
    .trim()
    .toLowerCase();
  const saved = await getSavedGithubTokens();
  const candidates = buildGithubTokenCandidates(
    authMode,
    { patToken: body.token, oauthToken: body.oauth_token },
    { patToken: saved.patToken, oauthToken: saved.oauthToken }
  );

  if (!apiUrl || !org || candidates.length === 0) {
    return NextResponse.json(
      { success: false, message: "GitHub API URL, organization, and credentials are required." },
      { status: 422 }
    );
  }

  let lastError: unknown = null;
  for (const token of candidates) {
    try {
      const orgName = await testGithubConnection({ apiUrl, org, token });
      return NextResponse.json({ success: true, message: `Connected to GitHub org ${orgName}.` });
    } catch (error) {
      lastError = error;
      if (!isGithubUnauthorized(error)) break;
    }
  }

  if (lastError) {
    return NextResponse.json(
      { success: false, message: `Connection failed: ${(lastError as Error).message}` },
      { status: 502 }
    );
  }

  return NextResponse.json({ success: false, message: "Connection failed." }, { status: 502 });
}
