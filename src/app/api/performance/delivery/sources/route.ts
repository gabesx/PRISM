import { NextRequest } from "next/server";
import { deliveryGate, json } from "@/lib/delivery/gate";
import { loadSources } from "@/lib/delivery/sources/load";
import { failure } from "@/lib/delivery/sources/http";
import { parsePage } from "@/lib/delivery/sources/validate";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const g = await deliveryGate("metrics", "delivery.view");
  if (!g.ok) return g.response;
  const p = parsePage(req.nextUrl.searchParams);
  if ("error" in p) return json({ message: p.error }, 422);
  const s = (req.nextUrl.searchParams.get("q") ?? "").trim();
  if (s.length > 100) return json({ message: "q is too long." }, 422);
  try {
    return json({ ...(await loadSources(g.user, g.scope, { ...p, search: s || null })) });
  } catch (e) {
    return failure(e, "load delivery sources");
  }
}
