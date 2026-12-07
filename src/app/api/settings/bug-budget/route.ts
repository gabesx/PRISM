import { NextRequest } from "next/server";
import { loadBugBudgetConfig } from "@/lib/performance/bugBudgetStore";
import { requireSettingsPermission, settingsJson } from "@/lib/settingsGuard";

/** The Bug Budget configuration (Momus: GET /api/settings/bug-budget/config). */
export async function GET(req: NextRequest) {
  const gate = await requireSettingsPermission(req, { write: false });
  if ("response" in gate) return gate.response;
  try {
    return settingsJson({ success: true, config: await loadBugBudgetConfig() }, 200);
  } catch (error) {
    console.error("Bug budget config load failed:", error);
    return settingsJson({ success: false, message: "Failed to load config." }, 500);
  }
}
