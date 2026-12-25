import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ pr: null as null | object, answer: {} as object, asked: vi.fn(), later: [] as (() => unknown)[], tick: vi.fn(async () => { throw new Error("GitHub is down"); }) }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (f: () => unknown) => { m.later.push(f); } }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ id: 5, role: "user" }), hasPermission: () => true }));
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => true }));
vi.mock("@/lib/prism/pulls/authorised", () => ({ findAuthorised: async () => m.pr }));
vi.mock("@/lib/prism/sync/refresh", () => ({ requestRefresh: async (...a: unknown[]) => { m.asked(...a); return m.answer; } }));
vi.mock("@/lib/prism/sync/tick", () => ({ syncMinuteTick: m.tick }));
const { POST } = await import("./route");
const call = () => POST(new NextRequest("http://localhost/x", { method: "POST" }), { params: Promise.resolve({ id: "1" }) });

beforeEach(() => { m.later.length = 0; m.asked.mockClear(); m.pr = { repositoryId: 3, number: 9 }; });

describe("asking for a refresh", () => {
  it("queues it and does the work after the answer; a failure there breaks nothing", async () => {
    m.answer = { status: "queued" };
    expect((await call()).status).toBe(202);
    expect(m.asked).toHaveBeenCalledWith(3, 9);
    expect(m.tick).not.toHaveBeenCalled();
    await expect(m.later[0]()).resolves.toBeUndefined();
  });
  it("asks for nothing when the person may not open the pull request", async () => {
    m.pr = null;
    expect((await call()).status).toBe(404);
    expect(m.asked).not.toHaveBeenCalled();
  });
  it("says why not, and starts nothing", async () => {
    m.answer = { status: "cooldown", retryAfterSeconds: 12 };
    const wait = await call();
    expect([wait.status, (await wait.json()).message]).toEqual([429, "Refreshed a moment ago. Try again in 12 seconds."]);
    m.answer = { status: "unavailable", reason: "sync_off" };
    expect((await call()).status).toBe(409);
    expect(m.later).toEqual([]);
  });
});
