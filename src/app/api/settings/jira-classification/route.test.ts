import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = { user: { id: 1 } as { id: number } | null };
vi.mock("@/lib/auth", () => ({ requirePermission: async () => auth.user }));
const m = { overview: vi.fn(), save: vi.fn(), remove: vi.fn(), preview: vi.fn() };
class PolicyError extends Error { constructor(readonly status: number, message: string) { super(message); } }
vi.mock("@/lib/classification/overview", () => ({ loadClassificationOverview: (...a: unknown[]) => m.overview(...a), previewPolicy: (...a: unknown[]) => m.preview(...a) }));
vi.mock("@/lib/classification/policies", () => ({ PolicyError, savePolicy: (...a: unknown[]) => m.save(...a), removePolicy: (...a: unknown[]) => m.remove(...a) }));
const { GET, POST } = await import("./route");
const { GET: PREVIEW } = await import("./preview/route");
import { NextRequest } from "next/server";

const post = (body: unknown, raw = false) => POST(new Request("http://x/api/settings/jira-classification", { method: "POST", body: raw ? (body as string) : JSON.stringify(body) }));
beforeEach(() => { Object.values(m).forEach((x) => x.mockReset()); auth.user = { id: 1 }; });

describe("access", () => {
  it("refuses everything without the settings permission and touches nothing", async () => {
    auth.user = null;
    expect((await GET()).status).toBe(403);
    expect((await post({ action: "set_project_policy", projectKey: "A" })).status).toBe(403);
    expect((await PREVIEW(new NextRequest("http://x/p?project=A"))).status).toBe(403);
    for (const f of Object.values(m)) expect(f).not.toHaveBeenCalled();
  });
  it("responses are never cached", async () => {
    m.overview.mockResolvedValue({ types: [] });
    expect((await GET()).headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("writes are validated before anything is called", () => {
  it.each([
    [{ action: "set_project_policy" }, "projectKey is required"],
    [{ action: "set_project_policy", projectKey: "A", include: "Task" }, "lists of issue type names"],
    [{ action: "set_project_policy", projectKey: "A", include: [1] }, "lists of issue type names"],
    [{ action: "other", projectKey: "A" }, "Unknown action"],
    [{ action: "remove_project_policy", projectKey: "x".repeat(121) }, "projectKey is required"],
  ])("rejects %j", async (body, text) => {
    const res = await post(body);
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain(text);
    expect(m.save).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
  });
  it("rejects a body that is not JSON", async () => expect((await post("{", true)).status).toBe(400));
});

describe("outcomes", () => {
  it("passes the actor and the cleaned input to the store", async () => {
    m.save.mockResolvedValue({ projectKey: "A" });
    const res = await post({ action: "set_project_policy", projectKey: " A ", include: [" Task "], exclude: [] });
    expect(res.status).toBe(200);
    expect(m.save).toHaveBeenCalledWith(1, { projectKey: "A", jiraProjectId: null, include: ["Task"], exclude: [] });
  });
  it("returns the store's refusal with its status and reason, not a generic error", async () => {
    m.save.mockRejectedValue(new PolicyError(422, "\"Bug\" is a defect type in the organisation settings."));
    const res = await post({ action: "set_project_policy", projectKey: "A", include: ["Bug"], exclude: [] });
    expect(res.status).toBe(422);
    expect((await res.json()).message).toMatch(/defect type/);
    m.remove.mockRejectedValue(new PolicyError(404, "That project has no policy."));
    expect((await post({ action: "remove_project_policy", projectKey: "A" })).status).toBe(404);
  });
  it("an unexpected failure is a generic 500 that leaks nothing", async () => {
    m.overview.mockRejectedValue(new Error("connection string with secret-ish detail"));
    const res = await GET();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/secret-ish/);
  });
  it("preview: a project is required, an unknown project is 404, and it is read-only", async () => {
    expect((await PREVIEW(new NextRequest("http://x/p"))).status).toBe(422);
    m.preview.mockResolvedValue(null);
    expect((await PREVIEW(new NextRequest("http://x/p?project=NOPE"))).status).toBe(404);
    m.preview.mockResolvedValue({ denominator: {} });
    const ok = await PREVIEW(new NextRequest("http://x/p?project=A&include=Task,Bug&exclude="));
    expect(ok.status).toBe(200);
    expect(m.preview).toHaveBeenLastCalledWith({ projectKey: "A", include: ["Task", "Bug"], exclude: [] });
    expect(m.save).not.toHaveBeenCalled();
  });
});
