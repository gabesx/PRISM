import { NextRequest } from "next/server";
import { failure } from "@/lib/capacity/gate";
import { can } from "@/lib/quality/access";
import { json, qualityGate, readBody } from "@/lib/quality/gate";
import { QUALITY_RULES } from "@/lib/quality/rules/engine";
import { loadQualityConfig, saveQualityConfig } from "@/lib/quality/rules/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const g = await qualityGate("release", "quality.view");
  if (!g.ok) return g.response;
  try {
    const config = await loadQualityConfig();
    return json({ config, rules: Object.values(QUALITY_RULES).map((r) => ({ ...r, config: config.rules[r.id] })), canConfigure: can(g.user, "quality.configure") });
  } catch (e) {
    return failure(e, "load the quality rule settings");
  }
}

/** quality.configure only. Rules stay OFF until switched on here; a save is audited (category quality, quality.rules_config_changed) with before and after. */
export async function PUT(req: NextRequest) {
  const g = await qualityGate("release", "quality.configure");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b) return json({ message: "Invalid request." }, 400);
  try {
    const r = await saveQualityConfig(g.user, b);
    return r.ok ? json({ config: r.config }) : json({ message: r.message }, r.status);
  } catch (e) {
    return failure(e, "save the quality rule settings");
  }
}
