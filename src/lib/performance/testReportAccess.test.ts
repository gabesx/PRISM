import { describe, expect, it } from "vitest";
import { canUseTestReports } from "./testReportAccess";

const user = (role: string, extraPermissions: string | null = null) => ({ role, extraPermissions }) as never;
const withAccess = JSON.stringify(["access_performance"]);

describe("canUseTestReports", () => {
  it("is open to every role that can use the performance app: Admin, Manager, Supervisor and User", () => {
    expect(canUseTestReports(user("admin"))).toBe(true);
    expect(canUseTestReports(user("manager"))).toBe(true);
    expect(canUseTestReports(user("supervisor"))).toBe(true);
    expect(canUseTestReports(user("user", withAccess))).toBe(true);
  });

  it("still needs the app-wide performance access, so a User without it is refused", () => {
    expect(canUseTestReports(user("user"))).toBe(false);
    expect(canUseTestReports(user("user", "not json"))).toBe(false);
    expect(canUseTestReports(user("user", JSON.stringify(["something_else"])))).toBe(false);
  });
});
