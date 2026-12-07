import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectBasicCard } from "./WorkloadProjectOnlyLayout";
import type { ProjectRow } from "@/lib/performance/workloadAnalysis";

const row = (over: Partial<ProjectRow> = {}): ProjectRow => ({ key: "Checkout", summary: "Checkout", issueCount: 3, storyPoints: 10, inProgressHours: 4, issues: [], ...over });
const render = (projectRows: ProjectRow[]) =>
  renderToStaticMarkup(<ProjectBasicCard year={2026} projectRows={projectRows} projectEntries={{}} hoursPerStoryPoint={1} projectSubtotal={1} frequency={1} />);

describe("ProjectBasicCard In Progress counts", () => {
  it("shows distinct issue counts for a squad's or tribe's epic row, apart from the hours", () => {
    const html = render([row({ inProgressNowCount: 2, inProgressHadCount: 5 })]);
    expect(html).toContain("Now 2");
    expect(html).toContain("Had time 5");
    expect(html).toContain("A count of issues, not hours.");
  });

  it("shows zeros as zeros, and nothing on a person's form, which carries no count", () => {
    expect(render([row({ inProgressNowCount: 0, inProgressHadCount: 0 })])).toContain("Now 0");
    const person = render([row()]);
    expect(person).not.toContain("Now ");
    expect(person).not.toContain("Had time");
  });
});
