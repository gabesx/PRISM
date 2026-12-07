import { describe, expect, it } from "vitest";
import { linkAccountsToRoster } from "./accountLinks";

describe("linkAccountsToRoster", () => {
  it("links on a case-insensitive, trimmed email in both directions", () => {
    const r = linkAccountsToRoster([{ id: 1, email: "Ayu@Allofresh.id" }], [{ id: 10, email: " ayu@allofresh.id " }]);
    expect(r.memberByAccount.get(1)).toBe(10);
    expect(r.accountByMember.get(10)).toBe(1);
  });
  it("links nothing without an email on either side, and never by name", () => {
    const r = linkAccountsToRoster([{ id: 1, email: "a@x.id" }, { id: 2, email: "" }], [{ id: 10, email: null }, { id: 11, email: "b@x.id" }]);
    expect(r.memberByAccount.size).toBe(0);
    expect(r.accountByMember.size).toBe(0);
  });
  it("refuses an ambiguous email (two roster rows, or two accounts)", () => {
    const twoMembers = linkAccountsToRoster([{ id: 1, email: "a@x.id" }], [{ id: 10, email: "a@x.id" }, { id: 11, email: "A@x.id" }]);
    expect(twoMembers.memberByAccount.size).toBe(0);
    const twoAccounts = linkAccountsToRoster([{ id: 1, email: "a@x.id" }, { id: 2, email: "a@x.id" }], [{ id: 10, email: "a@x.id" }]);
    expect(twoAccounts.accountByMember.size).toBe(0);
  });
});
