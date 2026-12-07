import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { clientIp } from "@/lib/clientIp";
import { hitRateLimit } from "@/lib/rateLimit";
import { requestOriginAllowed } from "@/lib/activity/origin";
import { matchActivityRoute } from "@/lib/activity/routes";
import { canRecordActivity, isActivityLogEnabled, recordVisits, remainingDailyRows, type ActivityVisit } from "@/lib/activity/store";

const MAX_BODY_BYTES = 4096;
const MAX_VISITS = 20;
const MAX_AGE_MS = 24 * 60 * 60_000;
const MAX_DURATION_MS = 2 * 60 * 60_000;
const USER_LIMIT_PER_MINUTE = 10;
const IP_LIMIT_PER_MINUTE = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (status: number, message: string) =>
  NextResponse.json({ success: false, message }, { status });

const isInt = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

const hasOnlyKeys = (o: object, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return fail(401, "Unauthenticated.");
  if (!canRecordActivity(user)) return fail(403, "Forbidden.");
  if (!requestOriginAllowed(req.headers)) return fail(403, "Forbidden.");
  if (!(await isActivityLogEnabled())) return new NextResponse(null, { status: 204 });

  const [byUser, byIp] = await Promise.all([
    hitRateLimit(`activity:user:${user.id}`, USER_LIMIT_PER_MINUTE, 60),
    hitRateLimit(`activity:ip:${clientIp(req)}`, IP_LIMIT_PER_MINUTE, 60),
  ]);
  if (!byUser.allowed || !byIp.allowed) return fail(429, "Too many requests.");

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return fail(413, "Payload too large.");
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return fail(413, "Payload too large.");

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail(400, "Invalid request.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body) || !hasOnlyKeys(body, ["sid", "visits"])) {
    return fail(422, "Invalid payload.");
  }
  const { sid, visits } = body as { sid?: unknown; visits?: unknown };
  if (typeof sid !== "string" || !UUID.test(sid)) return fail(422, "Invalid payload.");
  if (!Array.isArray(visits) || visits.length === 0 || visits.length > MAX_VISITS) return fail(422, "Invalid payload.");

  const now = Date.now();
  const rows: ActivityVisit[] = [];
  for (const visit of visits) {
    if (typeof visit !== "object" || visit === null || Array.isArray(visit) || !hasOnlyKeys(visit, ["path", "ageMs", "durMs"])) {
      return fail(422, "Invalid payload.");
    }
    const { path, ageMs, durMs } = visit as { path?: unknown; ageMs?: unknown; durMs?: unknown };
    if (typeof path !== "string" || !isInt(ageMs, MAX_AGE_MS) || !isInt(durMs, MAX_DURATION_MS)) {
      return fail(422, "Invalid payload.");
    }
    const match = matchActivityRoute(path);
    if (!match) continue;
    rows.push({
      route: match.route,
      targetJiraUserId: match.targetJiraUserId,
      enteredAt: new Date(now - ageMs - durMs),
      durationMs: durMs,
    });
  }

  if (rows.length === 0) return NextResponse.json({ success: true, stored: 0 });
  const remaining = await remainingDailyRows(user.id);
  if (remaining === 0) return fail(429, "Daily limit reached.");

  const stored = await recordVisits(user.id, sid, rows.slice(0, remaining));
  return NextResponse.json({ success: true, stored });
}
