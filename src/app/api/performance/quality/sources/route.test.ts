import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const gate = vi.fn();
const create = vi.fn();
vi.mock("@/lib/quality/gate", async (orig) => ({ ...(await orig<typeof import("@/lib/quality/gate")>()), qualityGate: (...a: unknown[]) => gate(...a) }));
vi.mock("@/lib/quality/sources/load", () => ({ loadSources: async () => ({ mappings: {} }) }));
vi.mock("@/lib/quality/sources/mappingsStore", () => ({
  MappingError: class extends Error { constructor(readonly status: number, m: string) { super(m); } },
  createMapping: (...a: unknown[]) => create(...a), deleteMapping: async () => ({ id: 1 }),
}));

const sources = await import("./route");
const mappings = await import("./mappings/route");
const post = (m: string, b: unknown) => new Request("http://x/api", { method: m, body: JSON.stringify(b) });

beforeEach(() => { gate.mockReset(); create.mockReset(); gate.mockResolvedValue({ ok: true, user: { id: 3 }, scope: {} }); create.mockResolvedValue({ id: 1 }); });

describe("quality sources routes", () => {
  it("GET is gated by metrics / quality.view; mapping writes by metrics / quality.configure", async () => {
    await sources.GET();
    await mappings.POST(post("POST", { kind: "link_tests", value: "Test" }));
    await mappings.DELETE(post("DELETE", { kind: "link_tests", value: "Test" }));
    expect(gate.mock.calls).toEqual([["metrics", "quality.view"], ["metrics", "quality.configure"], ["metrics", "quality.configure"]]);
  });
  it("denied callers never reach the store", async () => {
    gate.mockResolvedValue({ ok: false, response: NextResponse.json({ message: "Forbidden." }, { status: 403 }) });
    expect((await mappings.POST(post("POST", { kind: "link_tests", value: "Test" }))).status).toBe(403);
    expect(create).not.toHaveBeenCalled();
  });
  it("POST rejects unknown fields, passes the user, and maps store errors to their status", async () => {
    expect((await mappings.POST(post("POST", { kind: "a", value: "b", x: 1 }))).status).toBe(422);
    expect((await mappings.POST(post("POST", { kind: "link_tests", value: "Test" }))).status).toBe(201);
    expect(create).toHaveBeenCalledWith(3, "link_tests", "Test");
    const { MappingError } = await import("@/lib/quality/sources/mappingsStore");
    create.mockRejectedValue(new MappingError(409, "That name is already mapped for this kind."));
    expect((await mappings.POST(post("POST", { kind: "link_tests", value: "Test" }))).status).toBe(409);
  });
});
