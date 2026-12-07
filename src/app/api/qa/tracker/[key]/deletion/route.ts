import { NextRequest } from "next/server";
import { getPerfConfig } from "@/lib/performance/config";
import { markIssueDeleted, restoreIssue } from "@/lib/performance/deletionAdmin";
import { adminActionProbe } from "@/lib/performance/deletionProbe";
import { adminJson as json, requireTrackerAdmin } from "@/lib/performance/trackerAdminGuard";

/**
 * Administrator actions on tracker issues Jira no longer has:
 *   { action: "mark_deleted", confirm: true }  potentially deleted -> deleted (after a live Jira check)
 *   { action: "mark_deleted", confirm: true, force: true }  any active tracker row -> deleted (the admin's "Delete"; still a soft delete)
 *   { action: "restore",      confirm: true }  deleted -> active
 * Administrators only (role "admin"), enforced here, not in the UI. `confirm: true` is required in the body so the endpoint cannot be
 * triggered by an accidental or malformed call; the UI sends it only after its confirmation step.
 */

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
export const maxDuration = 30;

export async function POST(req: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const gate = await requireTrackerAdmin(req, { write: true });
  if ("response" in gate) return gate.response;
  const user = gate.user;

  const { key: rawKey } = await params;
  if (!ISSUE_KEY.test(rawKey)) return json({ success: false, message: "Invalid issue key." }, 400);
  const key = rawKey.toUpperCase();

  let body: { action?: unknown; confirm?: unknown; force?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ success: false, message: "Invalid JSON body." }, 400);
  }
  if (body.action !== "mark_deleted" && body.action !== "restore") return json({ success: false, message: "action must be mark_deleted or restore." }, 422);
  if (body.confirm !== true) return json({ success: false, message: "This action needs confirm: true." }, 422);
  if (body.force !== undefined && (body.force !== true || body.action !== "mark_deleted")) return json({ success: false, message: "force is only valid as true with mark_deleted." }, 422);

  try {
    const cfg = await getPerfConfig();
    const types = [...cfg.bugIssueTypeNames, ...cfg.defectIssueTypeNames];
    const result =
      body.action === "mark_deleted"
        ? await markIssueDeleted(key, { id: user.id }, await adminActionProbe(), types, new Date(), { force: body.force === true })
        : await restoreIssue(key, { id: user.id }, types);
    if (!result.ok) return json({ success: false, code: result.code, message: result.message, ...(result.cleared ? { cleared: true } : {}) }, result.status);
    return json({ success: true, key, ...result }, 200);
  } catch (error) {
    console.error("QA tracker deletion action failed:", error);
    return json({ success: false, message: "The action failed; nothing was changed." }, 500);
  }
}
