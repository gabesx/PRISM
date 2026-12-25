import { NextRequest } from "next/server";
import { isActivityArea, listActivity } from "@/lib/prism/activity";
import { json, parseId, prismGate } from "@/lib/prism/gate";

// The activity log of Settings, newest first (?area=, ?beforeId=). Read-only. Needs prism_manage, and like the rest of Settings it works while PRISM is off.

const PAGE = 30;

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_manage", { requireEnabled: false });
  if (!gate.ok) return gate.response;
  const area = req.nextUrl.searchParams.get("area");
  if (area !== null && !isActivityArea(area)) return json({ message: "Unknown area." }, 422);
  const before = req.nextUrl.searchParams.get("beforeId");
  const beforeId = before === null ? undefined : parseId(before);
  if (beforeId === null) return json({ message: "beforeId must be a positive number." }, 422);
  return json(await listActivity({ area: area ?? undefined, beforeId, limit: PAGE }));
}
