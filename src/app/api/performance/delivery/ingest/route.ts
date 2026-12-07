import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { deliveryGate, json, rangeFrom, readBody } from "@/lib/delivery/gate";
import { canSeeRepo, repoWhere } from "@/lib/delivery/scope";
import { allCapabilities } from "@/lib/delivery/ingest/registry";
import { IngestError, listRuns, requestStop, resumeRun, startRun } from "@/lib/delivery/ingest/runs";

export const dynamic = "force-dynamic";

// Manual, bounded delivery ingestion. Gate: deliveryGate("ingestion", "delivery.ingest") (session, capability, switch, scope).
// Nothing here schedules anything: a run exists only because POST was called.

const fail = (e: unknown, what: string): NextResponse => {
  if (e instanceof IngestError) return json({ message: e.message }, e.status);
  console.error(`[delivery-ingest] ${what} failed:`, e instanceof Error ? e.message : "unknown error");
  return json({ message: `Could not ${what}.` }, 500);
};

/** Recent runs (at most 50) for the repositories in the viewer's scope, plus what every registered adapter can and cannot supply. */
export async function GET() {
  const g = await deliveryGate("ingestion", "delivery.ingest");
  if (!g.ok) return g.response;
  try {
    return json({ runs: await listRuns(repoWhere(g.scope), 50), adapters: allCapabilities() });
  } catch (e) {
    return fail(e, "load ingestion runs");
  }
}

const POST_KEYS = new Set(["dataset", "repositoryId", "from", "to", "mode", "requestBudget"]);

/** body: { dataset, repositoryId, from: YYYY-MM-DD, to: YYYY-MM-DD (inclusive, at most 366 days), mode: execute | dry_run, requestBudget? (1..5000, default 200) } */
export async function POST(req: NextRequest) {
  const g = await deliveryGate("ingestion", "delivery.ingest");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b) return json({ message: "Invalid request." }, 400);
  if (Object.keys(b).some((k) => !POST_KEYS.has(k))) return json({ message: "Unknown field in the request." }, 422);
  if (typeof b.dataset !== "string") return json({ message: "dataset is required." }, 422);
  if (typeof b.repositoryId !== "number" || !Number.isInteger(b.repositoryId) || b.repositoryId < 1) return json({ message: "repositoryId must be a positive integer." }, 422);
  if (b.mode !== "execute" && b.mode !== "dry_run") return json({ message: "mode must be execute or dry_run." }, 422);
  if (b.requestBudget !== undefined && (typeof b.requestBudget !== "number" || !Number.isInteger(b.requestBudget) || b.requestBudget < 1 || b.requestBudget > 5000)) return json({ message: "requestBudget must be an integer from 1 to 5000." }, 422);
  if (typeof b.from !== "string" || typeof b.to !== "string") return json({ message: "from and to are required (YYYY-MM-DD)." }, 422);
  const range = rangeFrom(new URLSearchParams({ from: b.from, to: b.to }));
  if (range instanceof NextResponse) return range;
  try {
    // A repository outside the viewer's scope is indistinguishable from one that does not exist.
    if (!canSeeRepo(g.scope, b.repositoryId) || !(await prisma.scmRepository.findUnique({ where: { id: b.repositoryId }, select: { id: true } }))) return json({ message: "Repository not found." }, 404);
    const r = await startRun({ dataset: b.dataset, repositoryId: b.repositoryId, from: range.from, to: range.to, mode: b.mode, requestBudget: b.requestBudget as number | undefined, userId: g.user.id });
    return json({ run: r }, r.status === "running" ? 202 : 201);
  } catch (e) {
    return fail(e, "start the ingestion run");
  }
}

/** body: { id, action: pause | stop | resume } */
export async function PATCH(req: NextRequest) {
  const g = await deliveryGate("ingestion", "delivery.ingest");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b) return json({ message: "Invalid request." }, 400);
  if (typeof b.id !== "number" || !Number.isInteger(b.id) || b.id < 1) return json({ message: "id must be a positive integer." }, 422);
  if (b.action !== "pause" && b.action !== "stop" && b.action !== "resume") return json({ message: "action must be pause, stop or resume." }, 422);
  if (Object.keys(b).some((k) => k !== "id" && k !== "action")) return json({ message: "Unknown field in the request." }, 422);
  try {
    const run = await prisma.deliverySyncRun.findUnique({ where: { id: b.id }, select: { repositoryId: true } });
    if (!run || run.repositoryId === null ? g.scope.repositoryIds !== null || !run : !canSeeRepo(g.scope, run.repositoryId)) return json({ message: "Run not found." }, 404);
    if (b.action === "resume") {
      const r = await resumeRun(g.user.id, b.id);
      return r.ok ? json({ ok: true }) : json({ message: r.message ?? "Cannot resume." }, 409);
    }
    return (await requestStop(g.user.id, b.id, b.action)) ? json({ ok: true }) : json({ message: "Only a running run can be paused or stopped." }, 409);
  } catch (e) {
    return fail(e, "update the ingestion run");
  }
}
