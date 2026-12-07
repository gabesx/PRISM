import { describe, expect, it } from "vitest";
import { FROM_VALUES, fromForView, parseListParams, publicIdentity, viewForFrom, VIEW_PATHS } from "./http";

describe("parseListParams", () => {
  it("accepts good values and defaults everything else", () => {
    expect(parseListParams("authored", { q: "is:pr", tab: "closed", page: "3" })).toEqual({ view: "authored", q: "is:pr", tab: "closed", page: 3 });
    expect(parseListParams("all", new URLSearchParams("q=x&tab=weird&page=-4"))).toEqual({ view: "all", q: "x", tab: "open", page: 1 });
    for (const page of ["0", "abc", "1.5", "999999999", "NaN", ""]) expect(parseListParams("all", { page }).page, page).toBe(1);
    expect(parseListParams("all", { q: ["a", "b"] }).q).toBe("a");
    expect(parseListParams("all", { q: "x".repeat(900) }).q).toHaveLength(500);
  });
});

describe("navigation context (the from= value)", () => {
  it("maps back only the four known values; anything else is the plain list (no free-form return address, so no open redirect)", () => {
    for (const [from, view] of Object.entries(FROM_VALUES)) {
      expect(viewForFrom(from)).toBe(view);
      expect(fromForView(view)).toBe(from);
    }
    for (const evil of ["https://evil.example", "//evil.example", "/prism/../settings", "javascript:alert(1)", "__proto__", "constructor", "toString", "", null, undefined]) expect(viewForFrom(evil as string | null | undefined), String(evil)).toBe("all");
    expect(Object.values(VIEW_PATHS).every((p) => p.startsWith("/prism"))).toBe(true);
  });
});

describe("publicIdentity", () => {
  it("never carries the numeric id (a BigInt) into JSON", () => {
    expect(publicIdentity({ status: "linked", login: "Ann", loginKey: "ann", githubUserId: BigInt(5) })).toEqual({ status: "linked", login: "Ann" });
    expect(publicIdentity({ status: "unlinked", reason: "no_roster_match" })).toEqual({ status: "unlinked", reason: "no_roster_match" });
    expect(publicIdentity(null)).toBeNull();
    expect(() => JSON.stringify(publicIdentity({ status: "linked", login: "A", loginKey: "a", githubUserId: BigInt(1) }))).not.toThrow();
  });
});
