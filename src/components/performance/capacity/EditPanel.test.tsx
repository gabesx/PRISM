import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import EditPanel, { AdjustmentSection, MembershipSection, ScheduleSection } from "./EditPanel";

const write = async () => ({ ok: true as const, data: {} });
const caps = { individual: true, edit: true, override: true, snapshot: false };

describe("EditPanel initial state", () => {
  it("renders an accessible dialog that is loading until records arrive", () => {
    const html = renderToStaticMarkup(<EditPanel person={{ jiraUserId: 1, name: "Ann" }} caps={caps} squads={["Alpha"]} currentSquad="Alpha" onClose={() => {}} onChanged={() => {}} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("Ann");
    expect(html).toContain("Loading records");
    expect(html).not.toContain("Save membership");
  });
});

describe("create state (no records)", () => {
  it("explains Unknown for a missing schedule and offers valid, enabled forms", () => {
    const html = renderToStaticMarkup(<ScheduleSection uid={1} rows={[]} write={write} />);
    expect(html).toContain("Capacity for this person is Unknown, not zero");
    expect(html).toContain("Save schedule");
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Save schedule/);
    expect(html).not.toContain("Add new from date");
  });
  it("membership create form has no problems on defaults", () => {
    const html = renderToStaticMarkup(<MembershipSection uid={1} rows={[]} squads={["Alpha"]} currentSquad="Alpha" write={write} />);
    expect(html).toContain("No membership records");
    expect(html).not.toContain("list-disc");
  });
});

describe("edit state (existing records)", () => {
  it("lists the record with source and the end / add-new actions", () => {
    const row = { id: 5, jiraUserId: 1, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5], holidayRegion: "ID", validFrom: "2020-01-01", validTo: null, source: "manual", version: 4 };
    const html = renderToStaticMarkup(<ScheduleSection uid={1} rows={[row]} write={write} />);
    expect(html).toContain("8 h/day");
    expect(html).toContain("Mon, Tue, Wed, Thu, Fri");
    expect(html).toContain("Source: manual");
    expect(html).toContain("End on date");
    expect(html).toContain("Add new from date");
  });
});

describe("override form", () => {
  it("is offered only with the override capability, and starts disabled with the reason shown", () => {
    const withOverride = renderToStaticMarkup(<AdjustmentSection uid={1} rows={[]} squads={[]} currentSquad="Alpha" canOverride write={write} />);
    const without = renderToStaticMarkup(<AdjustmentSection uid={1} rows={[]} squads={[]} currentSquad="Alpha" canOverride={false} write={write} />);
    expect(withOverride).toContain("Add override of delivery hours");
    expect(without).not.toContain("Add override of delivery hours");
    expect(withOverride).toMatch(/at least 10 characters \(10 more needed\)/);
    expect(withOverride).toContain("Justification (required, at least 10 characters)");
  });
});
