import { NextRequest } from "next/server";
import { parseProjectSettings, type ProjectSettingsBody } from "@/lib/performance/bugBudget";
import { saveProjectSettings } from "@/lib/performance/bugBudgetStore";
import { requireSettingsPermission, settingsJson } from "@/lib/settingsGuard";

/** Save "Project Budget & Mapping" (Momus: POST /api/settings/bug-budget/save-project-settings). Same payload; validated before anything is written. */
export async function POST(req: NextRequest) {
  const gate = await requireSettingsPermission(req, { write: true });
  if ("response" in gate) return gate.response;

  let body: ProjectSettingsBody;
  try {
    body = (await req.json()) as ProjectSettingsBody;
  } catch {
    return settingsJson({ success: false, message: "Invalid JSON body." }, 400);
  }
  const parsed = parseProjectSettings(body ?? {});
  if (!parsed.ok) return settingsJson({ success: false, message: parsed.errors[0], errors: parsed.errors }, 422);

  try {
    await saveProjectSettings({ budgets: parsed.budgets, mappings: parsed.mappings }, gate.user.id);
    return settingsJson({ success: true, message: "Project settings saved.", warnings: parsed.warnings }, 200);
  } catch (error) {
    console.error("Bug budget project settings save failed:", error);
    return settingsJson({ success: false, message: "The save failed; nothing was changed." }, 500);
  }
}
