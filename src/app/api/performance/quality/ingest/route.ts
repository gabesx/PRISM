import { NextRequest } from "next/server";
import { json, qualityGate, readBody } from "@/lib/quality/gate";
import { INGEST_DATASETS, IngestError, MAX_ROW_BUDGET, DEFAULT_ROW_BUDGET, listRuns, requestStop, resumeRun, startRun } from "@/lib/quality/ingest/runs";

export const dynamic = "force-dynamic";

// Manual, bounded evidence materialisation. Gate: qualityGate("ingestion", "quality.ingest") (session, capability, switch, scope).
// Nothing here schedules anything: a run exists only because POST was called.

const fail = (e: unknown, what: string) => {
  if (e instanceof IngestError) return json({ message: e.message }, e.status);
  console.error(`[quality-ingest] ${what} failed:`, e instanceof Error ? e.message : "unknown error");
  return json({ message: `Could not ${what}.` }, 500);
};

/** Recent runs (at most 50). Counters are project-wide figures: hidden from restricted viewers. */
export async function GET() {
  const g = await qualityGate("ingestion", "quality.ingest");
  if (!g.ok) return g.response;
  try {
    return json({ runs: await listRuns(50, g.scope.restricted), datasets: [...INGEST_DATASETS], defaultRowBudget: DEFAULT_ROW_BUDGET, maxRowBudget: MAX_ROW_BUDGET });
  } catch (e) {
    return fail(e, "load ingestion runs");
  }
}

/** body: { dataset: evidence_refs | execution_snapshots, mode: execute | dry_run, rowBudget? (1..200000, default 20000) } */
export async function POST(req: NextRequest) {
  const g = await qualityGate("ingestion", "quality.ingest");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b) return json({ message: "Invalid request." }, 400);
  if (Object.keys(b).some((k) => k !== "dataset" && k !== "mode" && k !== "rowBudget")) return json({ message: "Unknown field in the request." }, 422);
  if (typeof b.dataset !== "string") return json({ message: "dataset is required." }, 422);
  try {
    const r = await startRun({ dataset: b.dataset, mode: b.mode as string, rowBudget: b.rowBudget as number | undefined, userId: g.user.id });
    return json({ run: r }, r.status === "running" ? 202 : 201);
  } catch (e) {
    return fail(e, "start the ingestion run");
  }
}

/** body: { id, action: pause | stop | resume } */
export async function PATCH(req: NextRequest) {
  const g = await qualityGate("ingestion", "quality.ingest");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b) return json({ message: "Invalid request." }, 400);
  if (typeof b.id !== "number" || !Number.isInteger(b.id) || b.id < 1) return json({ message: "id must be a positive integer." }, 422);
  if (b.action !== "pause" && b.action !== "stop" && b.action !== "resume") return json({ message: "action must be pause, stop or resume." }, 422);
  if (Object.keys(b).some((k) => k !== "id" && k !== "action")) return json({ message: "Unknown field in the request." }, 422);
  try {
    if (b.action === "resume") {
      const r = await resumeRun(g.user.id, b.id);
      return r.ok ? json({ ok: true }) : json({ message: r.message ?? "Cannot resume." }, r.message === "Run not found." ? 404 : 409);
    }
    return (await requestStop(g.user.id, b.id, b.action)) ? json({ ok: true }) : json({ message: "Only a running run can be paused or stopped." }, 409);
  } catch (e) {
    return fail(e, "update the ingestion run");
  }
}
