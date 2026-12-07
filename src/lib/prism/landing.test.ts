import { beforeEach, describe, expect, it, vi } from "vitest";

const flag = { on: true };
vi.mock("./flags", () => ({ prismEnabled: async () => flag.on }));
const { shouldLandInPrism } = await import("./landing");
const u = (role: string, extra: string[] = [], mustChangePassword = false) => ({ role, extraPermissions: extra.length ? JSON.stringify(extra) : null, mustChangePassword });

beforeEach(() => (flag.on = true));

describe("shouldLandInPrism", () => {
  it("sends a PRISM-capable person who has no performance access to PRISM instead of a 403", async () => {
    expect(await shouldLandInPrism(u("user", ["prism_access"]))).toBe(true);
  });
  it("does not for someone without prism_access (an Admin has prism_manage only), nor while PRISM is off", async () => {
    expect(await shouldLandInPrism(u("user"))).toBe(false);
    expect(await shouldLandInPrism(u("admin"))).toBe(false);
    flag.on = false;
    expect(await shouldLandInPrism(u("user", ["prism_access"]))).toBe(false);
  });
  it("never while a password change is forced (that page lives in the performance shell: redirecting would loop with the proxy)", async () => {
    expect(await shouldLandInPrism(u("user", ["prism_access"], true))).toBe(false);
  });
});

describe("mayOpenAccountPageWithoutPerformance", () => {
  it("lets a PRISM user, or anyone with a forced password change, reach My account without access_performance", async () => {
    const { mayOpenAccountPageWithoutPerformance: may } = await import("./landing");
    expect(may(u("user", ["prism_access"]))).toBe(true);
    expect(may(u("user", [], true))).toBe(true); // a forced change must be completable by anyone who is stuck on it
    expect(may(u("admin"))).toBe(true); // prism_manage counts as seeing PRISM
  });
  it("does not widen anything else: a plain user with no PRISM capability and no forced change gets nothing", async () => {
    const { mayOpenAccountPageWithoutPerformance: may } = await import("./landing");
    expect(may(u("user"))).toBe(false);
    expect(may(u("supervisor"))).toBe(false);
  });
});

describe("mayOpenPrismSettingsWithoutPerformance", () => {
  it("lets a person who administers PRISM (for example through a role based on User) open PRISM Integration without access_performance", async () => {
    const { mayOpenPrismSettingsWithoutPerformance: may } = await import("./landing");
    expect(may(u("user", ["prism_manage"]))).toBe(true);
    expect(may(u("admin"))).toBe(true);
  });
  it("gives nothing to PRISM content access alone, to a plain user, or while a password change is forced", async () => {
    const { mayOpenPrismSettingsWithoutPerformance: may } = await import("./landing");
    expect(may(u("user", ["prism_access"]))).toBe(false); // opening pull requests is not administering the integration
    expect(may(u("user"))).toBe(false);
    expect(may(u("user", ["prism_manage"], true))).toBe(false);
  });
});
