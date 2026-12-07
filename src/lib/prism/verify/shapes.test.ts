import { describe, expect, it } from "vitest";
import { PrismReader } from "../github/reader";
import { FakeGithub, pr } from "../sync/testGithub";
import { summarizeShapes, verifyGithubShapes } from "./shapes";

const reader = (gh: FakeGithub) => new PrismReader("tok", { fetch: gh.fetch as never, sleep: async () => undefined, requestLimit: 80 });

describe("verifyGithubShapes (against the fake GitHub, to test the checker itself)", () => {
  it("passes on well-formed data and prints counts only, never titles, bodies, names or diffs", async () => {
    const gh = new FakeGithub();
    gh.add("o/r", pr(1, { title: "SECRET-TITLE", body: "SECRET-BODY" }));
    gh.commits.set("o/r#1", [{ sha: "a".repeat(40), commit: { message: "SECRET-COMMIT" } }]);
    gh.files.set("o/r#1", [{ filename: "SECRET/path.ts", status: "modified", patch: "@@ -1 +1 @@\n+SECRET-DIFF" }, { filename: "x.png", status: "added" }]);
    const checks = await verifyGithubShapes(reader(gh), "o/r");
    expect(summarizeShapes(checks).fail).toBe(0);
    expect(checks.find((c) => c.id === "graphql-list")?.status).toBe("PASS");
    expect(checks.find((c) => c.id === "files#1")?.detail).toContain("1 without a patch");
    expect(JSON.stringify(checks)).not.toMatch(/SECRET/);
  });
  it("reports a failing request by its error code, and stops there", async () => {
    const gh = new FakeGithub();
    gh.failWith = { status: 403 };
    const checks = await verifyGithubShapes(reader(gh), "o/r");
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ id: "graphql-list", status: "FAIL" });
    expect(checks[0].detail).toMatch(/^request failed: /);
  });
  it("flags malformed entries instead of hiding them, and reports a missing rollup as informational", async () => {
    const gh = new FakeGithub();
    gh.add("o/r", pr(1, { headCommit: { nodes: [] } }));
    gh.files.set("o/r#1", [{ status: "added" }]);
    const checks = await verifyGithubShapes(reader(gh), "o/r");
    expect(checks.find((c) => c.id === "rollup")?.status).toBe("INFO");
    expect(checks.find((c) => c.id === "files#1")?.status).toBe("FAIL");
  });
  it("fails only when a comment has a line but no side; a position without a line (seen on real data) is information, not a failure", async () => {
    const mk = (over: Record<string, unknown>) => ({ id: 1, user: { login: "x", id: 1, type: "User" }, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", path: "a.ts", side: "RIGHT", ...over });
    const status = async (c: Record<string, unknown>[]) => {
      const gh = new FakeGithub();
      gh.add("o/r", pr(1));
      gh.reviewComments.set("o/r#1", c as never);
      return (await verifyGithubShapes(reader(gh), "o/r")).find((x) => x.id === "review-comments#1");
    };
    expect((await status([mk({ line: 3, position: 4, side: null })]))?.status).toBe("FAIL");
    const info = await status([mk({ line: 3, position: 4 }), mk({ id: 2, line: null, position: 7 }), mk({ id: 3, line: null, position: null })]);
    expect(info?.status).toBe("PASS");
    expect(info?.detail).toContain("position without line 1");
  });
  it("uses read requests only", async () => {
    const gh = new FakeGithub();
    gh.add("o/r", pr(1), pr(2));
    await verifyGithubShapes(reader(gh), "o/r");
    expect(gh.restPaths.length).toBeGreaterThan(0);
    expect(gh.restPaths.every((p) => p.startsWith("/repos/o/r/"))).toBe(true);
    expect(gh.graphqlCalls.every((c) => !/mutation/i.test(c.query))).toBe(true);
  });
});
