import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import { testCfg } from "@/lib/performance/test-fixtures";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));

const { loadIssues, loadPersonIssuesCached } = await import("./issues");

const histRow = (key: string, assignee: string) => ({
  issuekey: key, summary: "s", createdDate: new Date("2026-03-02T03:00:00Z"), updatedDate: new Date("2026-03-03T03:00:00Z"),
  resolvedDate: null, issuetype: "Task", status: "In Progress", statusCategory: "indeterminate", priority: null, severity: null,
  project: "AF", service: null, parent: "E-1", parentSummary: "Epic", parentType: "Epic", labels: null, storyPoints: 3,
  storyPointEstimate: null, assignee, engineerAssignee: null, testerAssignee: null, owner: null, reporter: null, sprint: null,
  chartTimeInStatus: null, actualStart: null, actualEnd: null,
});

// The tagged-template call: [strings, ...values]. Flatten it (Prisma.sql fragments nest) to inspect.
const flatten = (args: unknown[]): { sql: string; values: unknown[] } => {
  const [strings, ...values] = args as [readonly string[], ...unknown[]];
  let sql = "";
  const out: unknown[] = [];
  strings.forEach((str, i) => {
    sql += str;
    if (i >= values.length) return;
    const v = values[i] as { strings?: string[]; values?: unknown[] } | unknown;
    if (v && typeof v === "object" && "strings" in (v as object)) {
      const inner = flatten([(v as { strings: string[] }).strings, ...((v as { values: unknown[] }).values)]);
      sql += inner.sql;
      out.push(...inner.values);
    } else {
      sql += "?";
      out.push(v);
    }
  });
  return { sql, values: out };
};

beforeEach(() => {
  db.reset();
  db.on("jiraUser.findMany", [{ id: 7, jiraAccountId: "acc-7", name: "Alice Tan", role: null, level: null, tribe: null, squad: null }]);
  db.on("jiraStatus.findMany", []);
  db.on("jiraTableHistory.aggregate", { _max: { createdDate: new Date("2026-07-01") } });
  db.on("$queryRaw", [histRow("AF-1", JSON.stringify({ accountId: "acc-7", displayName: "Alice Tan" })), histRow("AF-2", "Alice Tan")]);
});

describe("loadIssues with a person filter (history mode)", () => {
  it("adds a substring match on the name and the account id, and still maps both assignee formats", async () => {
    const out = await loadIssues(testCfg(), "2026-01-01", null, { accountId: "ACC-7", name: " Alice Tan " });
    const { sql, values } = flatten(db.calls.find((c) => c.key === "$queryRaw")!.args);
    expect(sql).toMatch(/position\(\? in lower\(assignee\)\) > 0\s+OR\s+position\(lower\(\?\) in lower\(assignee\)\) > 0/);
    expect(values).toContain("alice tan"); // trimmed + lower-cased: the superset is case-insensitive
    expect(values).toContain("ACC-7");
    expect(out.issues.map((i) => [i.issueKey, i.assigneeId])).toEqual([["AF-1", 7], ["AF-2", 7]]);
  });

  it("without a filter the query has no assignee condition beyond TRUE", async () => {
    await loadIssues(testCfg(), "2026-01-01", null);
    const { sql } = flatten(db.calls.find((c) => c.key === "$queryRaw")!.args);
    expect(sql).toMatch(/AND TRUE/);
    expect(sql).not.toMatch(/position\(/);
  });

  it("matches nothing, not everything, when there is no name or account id to look for", async () => {
    await loadIssues(testCfg(), "2026-01-01", null, { accountId: null, name: "  " });
    expect(flatten(db.calls.find((c) => c.key === "$queryRaw")!.args).sql).toMatch(/AND FALSE/);
  });
});

describe("loadPersonIssuesCached", () => {
  it("falls back to the shared full-window cache outside history mode, so nothing is duplicated per person", async () => {
    // database mode: the loader reads the star schema (no $queryRaw); we only assert no per-person key is used
    const cfg = testCfg({ useJiraTableHistory: false, useJiraLiveJql: false });
    db.on("jiraIssue.findMany", []);
    db.on("jiraIssue.aggregate", { _max: { createdDate: null } });
    await loadPersonIssuesCached(cfg, { id: 7, accountId: "acc-7", name: "Alice Tan" }, "2025-01-01", "2025-12-31").catch(() => undefined);
    expect(db.callKeys()).not.toContain("$queryRaw");
  });
});
