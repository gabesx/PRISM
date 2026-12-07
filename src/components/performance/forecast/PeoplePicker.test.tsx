import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PeoplePicker, { PeopleListbox } from "./PeoplePicker";
import { describeOp, targetLabel } from "./ScenarioBuilder";
import { readStoredTarget, restoreScenario } from "@/lib/forecast/scenario";

const noop = () => {};

describe("PeopleListbox", () => {
  it("renders a listbox with options, the active one selected, names only", () => {
    const html = renderToStaticMarkup(<PeopleListbox id="l" people={[{ id: 4, name: "Ana Lee", squad: "Alpha" }, { id: 9, name: "Bo Chan", squad: null }]} status="ok" active={1} onPick={noop} />);
    expect(html).toContain('role="listbox"');
    expect(html.match(/role="option"/g)).toHaveLength(2);
    expect(html).toMatch(/id="l-opt-1"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="l-opt-0"[^>]*aria-selected="false"/);
    expect(html).toContain("Ana Lee");
    expect(html).not.toContain("No matches");
  });
  it("says no matches, searching, or an error instead of an empty box", () => {
    const e = (status: "ok" | "loading" | "error") => renderToStaticMarkup(<PeopleListbox id="l" people={[]} status={status} active={-1} onPick={noop} />);
    expect(e("ok")).toContain("No matches");
    expect(e("ok")).not.toContain('role="option"');
    expect(e("loading")).toContain("Searching");
    expect(e("error")).toContain("Could not search people");
  });
});

describe("PeoplePicker", () => {
  it("renders a labelled combobox, closed, showing the chosen name", () => {
    const html = renderToStaticMarkup(<PeoplePicker label="Person" squad="Alpha" value={{ id: 4, name: "Ana Lee", squad: "Alpha" }} onChange={noop} />);
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toContain('value="Ana Lee"');
    expect(html).toContain("Selected: Ana Lee");
    expect(html).toContain("<label");
    expect(html).not.toContain('role="listbox"');
  });
});

describe("scenario restore", () => {
  it("restores ops and target into the page state, and labels the target", () => {
    const stored = readStoredTarget({ v: 1, sprintId: 12, start: null, end: null, demandPoints: 8, asOf: "2026-03-01" });
    const r = restoreScenario({ squad: "Alpha", ops: [{ type: "defer_work", points: 3 }], target: stored });
    expect(r).toMatchObject({ ok: true, restored: { ops: [{ type: "defer_work", points: 3 }], target: { squad: "Alpha", sprintId: 12, demand: "8", asOf: "2026-03-01" } } });
    expect(targetLabel(stored)).toBe("target: sprint 12");
    expect(targetLabel(readStoredTarget({}))).toBe("target not saved");
  });
  it("describes people by name, never as a bare Jira id entry", () => {
    const op = { type: "person_unavailable" as const, jiraUserId: 4, startDate: "2026-03-02", endDate: "2026-03-03" };
    expect(describeOp(op, { 4: "Ana Lee" })).toContain("Ana Lee");
    expect(describeOp(op)).toContain("Person #4");
  });
});
