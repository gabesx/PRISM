import { NextRequest } from "next/server";
import { parseMultipliers } from "@/lib/performance/bugBudget";
import { saveMultipliers } from "@/lib/performance/bugBudgetStore";
import { requireSettingsPermission, settingsJson } from "@/lib/settingsGuard";

/** Save the Bug Cost Multiplier Settings (Momus: POST /api/settings/bug-budget/save-multipliers). Same flat body; every weight must be 0.1 to 1000. */
export async function POST(req: NextRequest) {
  const gate = await requireSettingsPermission(req, { write: true });
  if ("response" in gate) return gate.response;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return settingsJson({ success: false, message: "Invalid JSON body." }, 400);
  }
  let payload;
  try {
    payload = parseMultipliers(body && typeof body === "object" ? body : {});
  } catch (error) {
    return settingsJson({ success: false, message: error instanceof Error ? error.message : "Invalid multipliers" }, 422);
  }

  try {
    await saveMultipliers(payload, gate.user.id);
    return settingsJson({ success: true, message: "Multipliers saved." }, 200);
  } catch (error) {
    console.error("Bug budget multipliers save failed:", error);
    return settingsJson({ success: false, message: "The save failed; nothing was changed." }, 500);
  }
}
