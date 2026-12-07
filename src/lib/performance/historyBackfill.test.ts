import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {}, syncDb: () => ({}) }));
const { parseScope, ScopeError } = await import("./historyBackfill");

describe("parseScope", () => {
  it("builds JQL only from validated values", () => {
    expect(parseScope({ sprintIds: [5, 3, 5] }).jql).toBe("sprint in (3, 5) ORDER BY key ASC");
    expect(parseScope({ projectKeys: ["OD", "OPS"], updatedSince: "2026-01-01" }).jql).toBe('project in (OD, OPS) AND updated >= "2026-01-01" ORDER BY key ASC');
    expect(parseScope({ sprintIds: [1], projectKeys: ["OD"] }).jql).toBe("sprint in (1) AND project in (OD) ORDER BY key ASC");
  });
  it.each([
    [undefined], [{}], [{ updatedSince: "2026-01-01" }],
    [{ sprintIds: [] }], [{ sprintIds: ["1 OR 1=1"] }], [{ sprintIds: [0] }], [{ sprintIds: [1.5] }], [{ sprintIds: Array.from({ length: 51 }, (_, i) => i + 1) }],
    [{ projectKeys: ["od"] }], [{ projectKeys: ['OD") OR (project = "X'] }], [{ projectKeys: [] }],
    [{ projectKeys: ["OD"], updatedSince: "yesterday" }], [{ projectKeys: ["OD"], updatedSince: "2026-13-45" }], [{ sprintIds: [1], updatedSince: "2026-01-01" }],
  ])("rejects %j", (scope) => {
    expect(() => parseScope(scope)).toThrow(ScopeError);
  });
});
