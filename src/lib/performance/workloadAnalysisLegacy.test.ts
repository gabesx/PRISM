import { describe, expect, it } from "vitest";
import { readLegacySettings } from "./workloadAnalysisLegacy";

const row = (key: string, value: unknown) => ({ key, value: typeof value === "string" ? value : JSON.stringify(value) });

describe("readLegacySettings", () => {
  it("reads profiles, section rows and project hours from the old settings keys", () => {
    const data = readLegacySettings([
      row("workload_analysis.person.7", { departemen: "PTDD", useCalendar: true }),
      row("workload_analysis.sections.7", { daily: [{ text: "Standup", hour: 0.5 }] }),
      row("workload_analysis.project.7.2026", { TMS: { hour: 202.5, remark: "Feb" } }),
      row("workload_analysis.template", { workHoursPerMonth: 176 }), // the template stays a setting
      row("jira.url", "https://x.atlassian.net"),
    ]);
    expect(data.profiles.get(7)).toMatchObject({ departemen: "PTDD", useCalendar: true });
    expect(data.sections.get(7)?.daily[0]).toMatchObject({ text: "Standup", hour: 0.5, source: "manual" });
    expect(data.projects).toEqual([{ jiraUserId: 7, year: 2026, entries: { TMS: { hour: 202.5, remark: "Feb" } } }]);
    expect(data.unreadable).toEqual([]);
  });

  it("reports unparseable rows instead of guessing", () => {
    const data = readLegacySettings([row("workload_analysis.person.3", "{not json")]);
    expect(data.profiles.size).toBe(0);
    expect(data.unreadable).toEqual(["workload_analysis.person.3"]);
  });

  it("ignores old-format project keys (by epic key) only when they still parse to valid entries", () => {
    const data = readLegacySettings([row("workload_analysis.project.7.2026", { "E-12": { hour: 8, remark: "" } })]);
    expect(data.projects[0].entries).toEqual({ "E-12": { hour: 8, remark: "" } });
  });
});
