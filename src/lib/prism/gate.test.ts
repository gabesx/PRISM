import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = { user: null as null | { id: number; role: string; extraPermissions: string | null } };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user }));
const flag = { on: true };
vi.mock("./flags", () => ({ prismEnabled: async () => flag.on }));
const grants = new Map<string, "viewer" | "commenter">(); // key `${userId}:${repoId}`
const grantLevelFor = vi.fn(async (u: number, r: number) => grants.get(`${u}:${r}`) ?? null);
vi.mock("./scope", () => ({ grantLevelFor: (u: number, r: number) => grantLevelFor(u, r) }));

const { prismGate, prismPageUser, parseId } = await import("./gate");
const as = (role: string, extra: string[] = []) => (auth.user = { id: 5, role, extraPermissions: extra.length ? JSON.stringify(extra) : null });
const status = async (p: ReturnType<typeof prismGate>) => {
  const g = await p;
  return g.ok ? 200 : g.response.status;
};

beforeEach(() => {
  flag.on = true;
  grants.clear();
  grantLevelFor.mockClear();
  auth.user = null;
});

describe("repository grants are checked on top of the capability, on every call", () => {
  it("default deny: a capability holder with no grant gets 404 (existence not revealed)", async () => {
    as("user", ["prism_access"]);
    expect(await status(prismGate("prism_access", { repositoryId: 10 }))).toBe(404);
  });
  it("a grant on repository 10 opens 10 and nothing else (cross-repository)", async () => {
    as("user", ["prism_access"]);
    grants.set("5:10", "viewer");
    expect(await status(prismGate("prism_access", { repositoryId: 10 }))).toBe(200);
    expect(await status(prismGate("prism_access", { repositoryId: 11 }))).toBe(404);
  });
  it("prism_manage never stands in for a grant: an administrator with the capability but no grant is refused the repository", async () => {
    as("admin", ["prism_access"]); // admin holds prism_manage by role; add prism_access so only the grant is missing
    expect(await status(prismGate("prism_access", { repositoryId: 10 }))).toBe(404);
    expect(await status(prismGate("prism_manage", { repositoryId: 10 }))).toBe(404);
  });
  it("a grant without the capability is useless: the capability check comes first and loads no grant", async () => {
    as("user");
    grants.set("5:10", "commenter");
    expect(await status(prismGate("prism_access", { repositoryId: 10 }))).toBe(403);
    expect(grantLevelFor).not.toHaveBeenCalled();
  });
  it("commenting needs the commenter level (the viewer level is refused with 403) as well as the capability", async () => {
    as("user", ["prism_access", "prism_comment"]);
    grants.set("5:10", "viewer");
    expect(await status(prismGate("prism_comment", { repositoryId: 10, need: "commenter" }))).toBe(403);
    grants.set("5:10", "commenter");
    expect(await status(prismGate("prism_comment", { repositoryId: 10, need: "commenter" }))).toBe(200);
  });
  it("a revoked grant stops working on the very next call (nothing is cached)", async () => {
    as("user", ["prism_access"]);
    grants.set("5:10", "viewer");
    expect(await status(prismGate("prism_access", { repositoryId: 10 }))).toBe(200);
    grants.delete("5:10");
    expect(await status(prismGate("prism_access", { repositoryId: 10 }))).toBe(404);
    expect(grantLevelFor).toHaveBeenCalledTimes(2);
  });
  it("the order is session (401), capability (403), switch (404), grant (404)", async () => {
    expect(await status(prismGate("prism_access"))).toBe(401);
    as("user");
    flag.on = false;
    expect(await status(prismGate("prism_access"))).toBe(403); // capability before the switch: a stranger cannot learn whether it is on
    as("user", ["prism_access"]);
    expect(await status(prismGate("prism_access"))).toBe(404);
    expect(await status(prismGate("prism_access", { requireEnabled: false }))).toBe(200);
  });
});

describe("parseId", () => {
  it("accepts a positive integer in range and nothing else", () => {
    expect(parseId("12")).toBe(12);
    expect(parseId(7)).toBe(7);
    for (const v of ["0", "-1", "1.5", "1e3", "abc", "", " 1", "12345678901", 0, -2, 1.2, null, undefined, {}, [], 2147483648]) expect(parseId(v as never), String(v)).toBeNull();
  });
});

describe("prismPageUser: the page-level check that does not depend on the layout (a layout is not re-run on client-side navigation)", () => {
  it("returns the person only with a session, prism_access and the feature switched on", async () => {
    expect(await prismPageUser()).toBeNull(); // signed out
    as("user"); // no PRISM capability
    expect(await prismPageUser()).toBeNull();
    as("user", ["prism_access"]);
    expect(await prismPageUser()).toMatchObject({ id: 5 });
  });
  it("a revoked capability or a feature switched off stops the very next page render", async () => {
    as("user", ["prism_access"]);
    flag.on = false;
    expect(await prismPageUser()).toBeNull();
    flag.on = true;
    as("user"); // capability removed
    expect(await prismPageUser()).toBeNull();
  });
  it("prism_manage alone does not open content pages (managing is not content access)", async () => {
    as("admin");
    expect(await prismPageUser()).toBeNull();
  });
});
