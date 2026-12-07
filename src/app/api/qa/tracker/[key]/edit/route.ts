import { NextRequest } from "next/server";
import { getPerfConfig } from "@/lib/performance/config";
import { editIssue, loadEditOptions, loadEditSnapshot } from "@/lib/performance/rowAdmin";
import { adminJson, requireTrackerAdmin } from "@/lib/performance/trackerAdminGuard";

/**
 * Administrator edit of one tracker row, written directly to the database (see lib/performance/rowAdmin.ts for what that means).
 *   GET   the row's editable values, its version, and the choices for the dropdowns
 *   PATCH { version, changes: {...}, confirm: true }
 * Administrators only (role "admin"), enforced here, not in the UI.
 */

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
export const maxDuration = 30;

async function scope() {
  const cfg = await getPerfConfig();
  return { allowedTypes: [...cfg.bugIssueTypeNames, ...cfg.defectIssueTypeNames] };
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const gate = await requireTrackerAdmin(req, { write: false });
  if ("response" in gate) return gate.response;
  const { key: raw } = await params;
  if (!ISSUE_KEY.test(raw)) return adminJson({ success: false, message: "Invalid issue key." }, 400);
  try {
    const sc = await scope();
    const [snapshot, options] = await Promise.all([loadEditSnapshot(raw.toUpperCase(), sc), loadEditOptions(sc)]);
    if (!snapshot) return adminJson({ success: false, message: "Issue not found." }, 404);
    return adminJson({ success: true, ...snapshot, options }, 200);
  } catch (error) {
    console.error("QA tracker edit load failed:", error);
    return adminJson({ success: false, message: "Failed to load the issue." }, 500);
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const gate = await requireTrackerAdmin(req, { write: true });
  if ("response" in gate) return gate.response;
  const { key: raw } = await params;
  if (!ISSUE_KEY.test(raw)) return adminJson({ success: false, message: "Invalid issue key." }, 400);

  let body: { version?: unknown; changes?: unknown; confirm?: unknown };
  try {
    body = await req.json();
  } catch {
    return adminJson({ success: false, message: "Invalid JSON body." }, 400);
  }
  if (body.confirm !== true) return adminJson({ success: false, message: "This action needs confirm: true." }, 422);
  if (typeof body.version !== "string") return adminJson({ success: false, message: "version is required.", fields: { version: "required" } }, 422);

  try {
    const result = await editIssue(raw.toUpperCase(), { id: gate.user.id }, body.changes, body.version, await scope());
    if (!result.ok) return adminJson({ success: false, code: result.code, message: result.message, ...(result.fields ? { fields: result.fields } : {}) }, result.status);
    return adminJson({ success: true, key: raw.toUpperCase(), changed: result.changed, version: result.version }, 200);
  } catch (error) {
    console.error("QA tracker edit failed:", error);
    return adminJson({ success: false, message: "The edit failed; nothing was changed." }, 500);
  }
}
