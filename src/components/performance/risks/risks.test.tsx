import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import RiskRow from "./RiskRow";
import { availableActions, failureMessage, fmtNum, reasonValid, type RiskView } from "./shared";

const risk = (over: Partial<RiskView> = {}): RiskView => ({
  id: 7, ruleId: "wip_overload", scope: { type: "squad", name: "Checkout" }, severity: "critical", status: "open", value: 12, threshold: 8, unit: "count",
  explanation: "Too much work in progress.", evidence: { issueKeys: ["CHK-1"], facts: { wip: 12 } }, evaluationPeriod: "Sprint 4",
  dataFreshness: { asOf: "2026-11-02", dataAgeHours: 5 }, recommendation: "Finish before starting.", occurrences: 2, version: 3,
  dismissedReason: null, handledAt: null, firstSeenAt: "2026-11-01T00:00:00.000Z", lastSeenAt: "2026-11-02T00:00:00.000Z", resolvedAt: null, ...over,
});

describe("risk actions by status", () => {
  it("offers the transitions the server accepts, and none for a resolved risk", () => {
    expect(availableActions("open")).toEqual(["acknowledge", "dismiss", "resolve"]);
    expect(availableActions("acknowledged")).toEqual(["dismiss", "resolve", "reopen"]);
    expect(availableActions("dismissed")).toEqual(["resolve", "reopen"]);
    expect(availableActions("resolved")).toEqual([]);
  });
});

describe("dismissal reason", () => {
  it("needs 10 to 500 characters after trimming", () => {
    expect(reasonValid("")).toBe(false);
    expect(reasonValid("too short")).toBe(false);
    expect(reasonValid("          x          ")).toBe(false);
    expect(reasonValid("known and accepted")).toBe(true);
    expect(reasonValid("x".repeat(500))).toBe(true);
    expect(reasonValid("x".repeat(501))).toBe(false);
  });
});

describe("failure messages", () => {
  it("explains a version conflict and leaves other errors untouched", () => {
    expect(failureMessage(409, "This risk was changed by someone else.")).toMatch(/reload the list/);
    expect(failureMessage(403, "Forbidden.")).toBe("Forbidden.");
  });
});

describe("RiskRow", () => {
  it("states severity and status in words, with the value against its limit and data freshness", () => {
    const html = renderToStaticMarkup(<RiskRow risk={risk()} rule={undefined} canManage jiraBaseUrl={null} onChanged={() => undefined} />);
    expect(html).toContain("Critical");
    expect(html).toContain("Open");
    expect(html).toContain("Checkout");
    expect(html).toContain("Value 12 against limit 8");
    expect(html).toContain("as of 02 Nov 2026");
    expect(html).toContain('aria-expanded="false"');
  });
  it("does not show management buttons or details until expanded", () => {
    const html = renderToStaticMarkup(<RiskRow risk={risk()} rule={undefined} canManage jiraBaseUrl={null} onChanged={() => undefined} />);
    expect(html).not.toContain("Dismiss…");
    expect(html).not.toContain("Too much work in progress.");
  });
  it("shows a missing value as a dash rather than zero", () => {
    expect(fmtNum(null, "count")).toBe("—");
    expect(fmtNum(0, "count")).toBe("0");
  });
});
