import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const gate = vi.fn();
const startRun = vi.fn();
vi.mock("@/lib/delivery/gate", async (orig) => ({ ...(await orig<typeof import("@/lib/delivery/gate")>()), deliveryGate: (...a: unknown[]) => gate(...a) }));
vi.mock("@/lib/db", () => ({ prisma: { scmRepository: { findUnique: async () => ({ id: 1 }) }, deliverySyncRun: { findUnique: async () => null } } }));
vi.mock("@/lib/delivery/ingest/runs", () => ({ IngestError: class extends Error { constructor(readonly status: number, m: string) { super(m); } }, listRuns: async () => [], requestStop: async () => true, resumeRun: async () => ({ ok: true }), startRun: (...a: unknown[]) => startRun(...a) }));

const route = await import("./route");
const okGate = { ok: true, user: { id: 7 }, ctx: {}, scope: { restricted: false, repositoryIds: null, squads: null, visibleAuthors: null } };
const post = (b: unknown) => route.POST(new NextRequest("http://x/api", { method: "POST", body: JSON.stringify(b) }));
const good = { dataset: "pull_requests", repositoryId: 1, from: "2026-01-01", to: "2026-01-31", mode: "dry_run" };

beforeEach(() => { gate.mockReset(); startRun.mockReset(); gate.mockResolvedValue(okGate); startRun.mockResolvedValue({ id: 1, status: "dry_run_done", counters: {} }); });

describe("ingest route", () => {
  it("is force-dynamic and gated by ingestion/delivery.ingest on every method", async () => {
    expect(route.dynamic).toBe("force-dynamic");
    const denied = NextResponse.json({ message: "Forbidden." }, { status: 403 });
    gate.mockResolvedValue({ ok: false, response: denied });
    for (const r of [await route.GET(), await post(good), await route.PATCH(new NextRequest("http://x/api", { method: "PATCH", body: "{}" }))]) expect(r.status).toBe(403);
    expect(gate.mock.calls.every((c) => c[0] === "ingestion" && c[1] === "delivery.ingest")).toBe(true);
    expect(gate).toHaveBeenCalledTimes(3);
    expect(startRun).not.toHaveBeenCalled();
  });
  it("validates strictly with 422", async () => {
    for (const bad of [{ ...good, dataset: 5 }, { ...good, repositoryId: "1" }, { ...good, mode: "go" }, { ...good, requestBudget: 5001 }, { ...good, requestBudget: 0 }, { ...good, from: "2026-1-1" }, { ...good, to: "2027-06-01" }, { ...good, extra: 1 }]) {
      expect((await post(bad)).status).toBe(422);
    }
    expect(startRun).not.toHaveBeenCalled();
    expect((await post(good)).status).toBe(201);
    expect(startRun.mock.calls[0][0]).toMatchObject({ userId: 7, mode: "dry_run" });
  });
  it("PATCH validates id and action", async () => {
    const p = (b: unknown) => route.PATCH(new NextRequest("http://x/api", { method: "PATCH", body: JSON.stringify(b) }));
    expect((await p({ id: 1, action: "delete" })).status).toBe(422);
    expect((await p({ id: "1", action: "pause" })).status).toBe(422);
    expect((await p({ id: 1, action: "pause" })).status).toBe(404); // unknown run
  });
});
