import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = { user: null as null | { id: number; role: string; extraPermissions: string | null } };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user }));
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => true }));
const setExecutor = vi.fn();
vi.mock("@/lib/prism/pulls/executor", () => ({ setExecutor: (...a: unknown[]) => setExecutor(...a) }));
const { PUT } = await import("./route");

const call = (id: string, body: unknown, raw?: string) =>
  PUT(new Request("http://x/api", { method: "PUT", body: raw ?? JSON.stringify(body) }) as never, { params: Promise.resolve({ id }) });
const asUser = (extra: string[] = ["prism_access"]) => (auth.user = { id: 5, role: "user", extraPermissions: JSON.stringify(extra) });

beforeEach(() => {
  auth.user = null;
  setExecutor.mockReset();
});

describe("PUT /api/prism/pull-requests/[id]/executor", () => {
  it("signed out is 401 and nothing is called; a person without prism_access (an administrator included) is 403", async () => {
    expect((await call("1", { userId: 2 })).status).toBe(401);
    auth.user = { id: 5, role: "user", extraPermissions: null };
    expect((await call("1", { userId: 2 })).status).toBe(403);
    auth.user = { id: 5, role: "admin", extraPermissions: null }; // prism_manage is not a content permission
    expect((await call("1", { userId: 2 })).status).toBe(403);
    expect(setExecutor).not.toHaveBeenCalled();
  });
  it("validates the id and the body before anything is looked up", async () => {
    asUser();
    expect((await call("abc", { userId: 2 })).status).toBe(404);
    expect((await call("1", null, "not json")).status).toBe(422);
    expect((await call("1", {})).status).toBe(422);
    expect((await call("1", { userId: "2; drop table x" })).status).toBe(422);
    expect((await call("1", { userId: -3 })).status).toBe(422);
    expect((await call("1", { userId: 1.5 })).status).toBe(422);
    expect(setExecutor).not.toHaveBeenCalled();
  });
  it("passes the caller's own id (never one from the body) and maps the outcomes: set, clear, not found, not eligible", async () => {
    asUser();
    setExecutor.mockResolvedValueOnce({ ok: true, executor: { id: 2, name: "Qyaqya" }, changed: true });
    const ok = await call("7", { userId: 2, actorId: 99 });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ success: true, executor: { name: "Qyaqya" }, changed: true });
    expect(setExecutor).toHaveBeenLastCalledWith(5, 7, 2);
    setExecutor.mockResolvedValueOnce({ ok: true, executor: null, changed: true });
    await call("7", { userId: null });
    expect(setExecutor).toHaveBeenLastCalledWith(5, 7, null);
    setExecutor.mockResolvedValueOnce({ ok: false, reason: "not_found" });
    expect((await call("7", { userId: 2 })).status).toBe(404);
    setExecutor.mockResolvedValueOnce({ ok: false, reason: "not_eligible" });
    expect((await call("7", { userId: 2 })).status).toBe(409);
  });
  it("responses are never cached", async () => {
    asUser();
    setExecutor.mockResolvedValueOnce({ ok: false, reason: "not_found" });
    expect((await call("7", { userId: 2 })).headers.get("cache-control")).toBe("private, no-store");
  });
});
