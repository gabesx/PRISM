import { NextRequest } from "next/server";
import { requireSettingsPermission, settingsJson } from "@/lib/settingsGuard";
import { loadTcmsSettingsView, saveTcmsSettings } from "@/lib/integrations/tcms/settings";

/**
 * The TCMS connection (Settings -> Test Case Management Integration). Administrators only (manage_settings). The token is write-only: GET
 * reports whether one is saved and its last four characters, never the token; PUT saves any of baseUrl, timeoutMs and token, or removes
 * the token with clearToken. Every field is validated before anything is written, and the audit entry names fields, not values.
 */
export async function GET(req: NextRequest) {
  const gate = await requireSettingsPermission(req, { write: false });
  if ("response" in gate) return gate.response;
  return settingsJson({ success: true, ...(await loadTcmsSettingsView()) }, 200);
}

export async function PUT(req: NextRequest) {
  const gate = await requireSettingsPermission(req, { write: true });
  if ("response" in gate) return gate.response;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return settingsJson({ success: false, message: "Invalid request." }, 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return settingsJson({ success: false, message: "Invalid request." }, 400);
  const b = body as Record<string, unknown>;
  const result = await saveTcmsSettings(gate.user.id, { token: b.token, clearToken: b.clearToken, baseUrl: b.baseUrl, timeoutMs: b.timeoutMs });
  if (!result.ok) return settingsJson({ success: false, message: result.message, errors: result.errors }, result.status);
  return settingsJson({ success: true, changed: result.changed, ...(await loadTcmsSettingsView()) }, 200);
}
