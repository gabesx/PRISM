import { NextRequest } from "next/server";
import { failure } from "@/lib/capacity/gate";
import { can } from "@/lib/delivery/access";
import { deliveryGate, json, readBody } from "@/lib/delivery/gate";
import { DELIVERY_RULES } from "@/lib/delivery/rules/engine";
import { loadDeliveryConfig, saveDeliveryConfig } from "@/lib/delivery/rules/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const g = await deliveryGate("reliability", "delivery.view");
  if (!g.ok) return g.response;
  try {
    const config = await loadDeliveryConfig();
    return json({ config, rules: Object.values(DELIVERY_RULES).map((r) => ({ ...r, config: config.rules[r.id] })), canConfigure: can(g.user, "delivery.configure") });
  } catch (e) {
    return failure(e, "load the delivery rule settings");
  }
}

/** delivery.configure only. Rules stay OFF until switched on here; a save is audited (category delivery) with before and after. */
export async function PUT(req: NextRequest) {
  const g = await deliveryGate("reliability", "delivery.configure");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b) return json({ message: "Invalid request." }, 400);
  try {
    const r = await saveDeliveryConfig(g.user, b);
    return r.ok ? json({ config: r.config }) : json({ message: r.message }, r.status);
  } catch (e) {
    return failure(e, "save the delivery rule settings");
  }
}
