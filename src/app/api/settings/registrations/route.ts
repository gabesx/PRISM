import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth";
import { listRegistrationRequests, type RequestStatus } from "@/lib/registration";
import { json } from "@/lib/roles/http";

export const dynamic = "force-dynamic";

const FILTERS = ["pending", "approved", "rejected", "all"] as const;

/** Registration requests for the Settings screen. Needs manage_users, checked here and not only by hiding the screen. */
export async function GET(req: NextRequest) {
  if (!(await requirePermission("manage_users"))) return json({ message: "Forbidden." }, 403);
  const asked = req.nextUrl.searchParams.get("status") ?? "pending";
  if (!(FILTERS as readonly string[]).includes(asked)) return json({ message: "Unknown status filter." }, 422);
  return json(await listRegistrationRequests(asked as RequestStatus | "all"));
}
