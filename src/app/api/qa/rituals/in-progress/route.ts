import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { loadActorContext } from "@/lib/performance/actor";
import { formatDuration } from "@/lib/performance/dates";
import { getJiraCreds, resolveChangelogDurations } from "@/lib/performance/jira";
import { prisma } from "@/lib/db";
import { hitRateLimit } from "@/lib/rateLimit";
import { issueVisibleInScope, qualityKind } from "@/lib/performance/qaRituals";

export const maxDuration = 120;

// One Jira issue key: PROJECT-123. Anything else never reaches the database or Jira.
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,19}-\d{1,9}$/;
const KEY_CAP = 40;
const RAW_KEYS_MAX_LENGTH = 1_000;
// Each request can fan out to one Jira changelog call per key, on the shared Jira credential.
// The board asks for one page of keys at a time, so these limits are far above normal use.
const REQUESTS_PER_MINUTE = 60;
const MAX_IN_FLIGHT_PER_USER = 3;
// Per server instance: a cap on simultaneous Jira fan-outs by one user, on top of the per-minute budget.
const inFlight = new Map<number, number>();

type ParsedKeys = { ok: true; keys: string[] } | { ok: false; status: number; message: string };

function parseKeys(raw: string | null): ParsedKeys {
  if (!raw) return { ok: false, status: 400, message: "keys is required." };
  if (raw.length > RAW_KEYS_MAX_LENGTH) return { ok: false, status: 413, message: "keys is too long." };
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const key = part.trim().toUpperCase();
    if (!key) continue;
    if (!ISSUE_KEY.test(key)) return { ok: false, status: 422, message: "keys must be Jira issue keys like ABC-123." };
    seen.add(key);
  }
  if (seen.size === 0) return { ok: false, status: 400, message: "keys is required." };
  if (seen.size > KEY_CAP) return { ok: false, status: 413, message: `At most ${KEY_CAP} keys per request.` };
  return { ok: true, keys: [...seen] };
}

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const parsed = parseKeys(req.nextUrl.searchParams.get("keys"));
  if (!parsed.ok) {
    return NextResponse.json({ success: false, message: parsed.message }, { status: parsed.status });
  }
  const { keys } = parsed;

  const budget = await hitRateLimit(`qa-in-progress:${user.id}`, REQUESTS_PER_MINUTE, 60);
  if (!budget.allowed) {
    return NextResponse.json(
      { success: false, message: "Too many requests. Please slow down." },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } }
    );
  }
  if ((inFlight.get(user.id) ?? 0) >= MAX_IN_FLIGHT_PER_USER) {
    return NextResponse.json(
      { success: false, message: "Too many requests in progress. Please retry shortly." },
      { status: 429, headers: { "Retry-After": "5" } }
    );
  }
  inFlight.set(user.id, (inFlight.get(user.id) ?? 0) + 1);

  try {
    const { cfg, visibleIds } = await loadActorContext(user);
    const creds = await getJiraCreds();
    if (!creds) {
      return NextResponse.json({ success: true, durations: {} });
    }

    const rows = await prisma.jiraIssue.findMany({
      where: { issueKey: { in: keys }, deletedAt: null },
      select: {
        issueKey: true,
        assigneeId: true,
        createdDate: true,
        inProgressDurationSeconds: true,
        issueType: { select: { name: true } },
      },
    });
    // Same rule as the board (issueVisibleInScope): bugs and defects are shown whoever the assignee is. Any other key
    // outside the actor's scope is answered exactly like one that does not exist, and is never sent to Jira.
    const visibleIdSet = visibleIds === null ? null : new Set(visibleIds);
    const byKey = new Map(rows.filter((r) => issueVisibleInScope(r.assigneeId, visibleIdSet, qualityKind(r.issueType?.name ?? null, cfg))).map((r) => [r.issueKey, r]));

    const items = keys.flatMap((issueKey) => {
      const row = byKey.get(issueKey);
      if (!row) return [];
      return [
        {
          issueKey,
          createdIso: row.createdDate?.toISOString() ?? null,
          fallbackSeconds:
            row.inProgressDurationSeconds != null ? Number(row.inProgressDurationSeconds) : null,
        },
      ];
    });

    const resolved = await resolveChangelogDurations(creds, items, cfg);

    const durations: Record<string, { seconds: number | null; label: string | null }> = {};
    for (const key of keys) {
      const seconds = resolved.get(key)?.inProgressSeconds ?? null;
      durations[key] = { seconds, label: formatDuration(seconds) };
    }
    return NextResponse.json({ success: true, durations });
  } catch (error) {
    console.error("[qa/rituals/in-progress]", error);
    return NextResponse.json({ success: false, message: "Failed to load in-progress time." }, { status: 500 });
  } finally {
    const left = (inFlight.get(user.id) ?? 1) - 1;
    if (left <= 0) inFlight.delete(user.id);
    else inFlight.set(user.id, left);
  }
}
