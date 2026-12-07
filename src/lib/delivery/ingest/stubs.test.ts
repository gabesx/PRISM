import { describe, expect, it } from "vitest";
import { DATASETS } from "../types";
import { isUnavailable } from "./contracts";
import { allCapabilities, resolveAdapter } from "./registry";

const win = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-02-01T00:00:00Z") };
const repo = { id: 1, fullName: "o/r", provider: "gitlab" };

describe("registry", () => {
  it("serves GitHub repositories with live adapters for the four ingestible datasets", () => {
    for (const d of ["pull_requests", "commits", "pipelines", "deployments"] as const) expect(resolveAdapter(d, "github").live).toBe(true);
  });
  it("incidents are never live, even for GitHub", () => {
    expect(resolveAdapter("incidents", "github").live).toBe(false);
  });
  it("every contract-only adapter returns Unavailable with a reason and performs no work", async () => {
    for (const d of DATASETS) {
      const a = resolveAdapter(d, "gitlab");
      expect(a.live).toBe(false);
      for (const r of [await a.plan(undefined, repo, win), await a.fetchPage(undefined, repo, win, null)]) {
        expect(isUnavailable(r)).toBe(true);
        expect((r as { reason: string }).reason).toMatch(/contract-only|No |does not supply/);
      }
    }
  });
  it("declares only GitHub as live, and declares what contract-only providers cannot supply", () => {
    const caps = allCapabilities();
    expect(caps.filter((c) => c.live).map((c) => c.provider)).toEqual(["github"]);
    expect(caps.map((c) => c.provider)).toEqual(expect.arrayContaining(["gitlab", "jenkins", "generic_deployment", "jira_incidents", "pagerduty"]));
    for (const c of caps.filter((x) => !x.live)) {
      expect(c.summary).toMatch(/CONTRACT-ONLY/);
      for (const d of Object.values(c.datasets)) {
        expect(d.supplies).toEqual([]);
        expect(d.cannotSupply.length).toBeGreaterThan(0);
      }
    }
  });
});
