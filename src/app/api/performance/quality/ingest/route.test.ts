import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const gate = vi.fn();
const startRun = vi.fn();
vi.mock("@/lib/quality/gate", async (orig) => ({ ...(await orig<typeof import("@/lib/quality/gate")>()), qualityGate: (...a: unknown[]) => gate(...a) }));
vi.mock("@/lib/quality/ingest/runs", () => ({
  INGEST_DATASETS: ["evidence_refs", "execution_snapshots"], DEFAULT_ROW_BUDGET: 20000, MAX_ROW_BUDGET: 200000,
  IngestError: class extends Error { constructor(readonly status: number, m: string) { super(m); } },
  listRuns: async () => [], requestStop: async () => true, resumeRun: async () => ({ ok: true }), startRun: (...a: unknown[]) => startRun(...a),
}));

const route = await import("./route");
const okGate = { ok: true, user: { id: 7 }, scope: { restricted: false } };
const req = (method: string, b?: unknown) => new NextRequest("http://x/api", { method, body: b === undefined ? undefined : JSON.stringify(b) });

beforeEach(() => { gate.mockReset(); startRun.mockReset(); gate.mockResolvedValue(okGate); startRun.mockResolvedValue({ id: 1, status: "dry_run_done", counters: {} }); });

describe("quality ingest route", () => {
  it("is force-dynamic and gated by ingestion / quality.ingest on every method", async () => {
    expect(route.dynamic).toBe("force-dynamic");
    gate.mockResolvedValue({ ok: false, response: NextResponse.json({ message: "Forbidden." }, { status: 403 }) });
    for (const r of [await route.GET(), await route.POST(req("POST", {})), await route.PATCH(req("PATCH", {}))]) expect(r.status).toBe(403);
    expect(gate.mock.calls.every((c) => c[0] === "ingestion" && c[1] === "quality.ingest")).toBe(true);
    expect(startRun).not.toHaveBeenCalled();
  });
  it("POST passes the user and budget, rejects unknown fields", async () => {
    expect((await route.POST(req("POST", { dataset: "evidence_refs", mode: "dry_run", rowBudget: 50, extra: 1 }))).status).toBe(422);
    expect((await route.POST(req("POST", { mode: "dry_run" }))).status).toBe(422);
    expect((await route.POST(req("POST", { dataset: "evidence_refs", mode: "dry_run", rowBudget: 50 }))).status).toBe(201);
    expect(startRun.mock.calls[0][0]).toEqual({ dataset: "evidence_refs", mode: "dry_run", rowBudget: 50, userId: 7 });
  });
  it("PATCH validates id and action", async () => {
    expect((await route.PATCH(req("PATCH", { id: 1, action: "delete" }))).status).toBe(422);
    expect((await route.PATCH(req("PATCH", { id: "1", action: "pause" }))).status).toBe(422);
    expect((await route.PATCH(req("PATCH", { id: 1, action: "pause" }))).status).toBe(200);
  });
});
