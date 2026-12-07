import { describe, expect, it } from "vitest";
import { GUARD_KEY, classifyPopstate, isGuardEntry, linkLeavesPage } from "./unsavedNavigation";

const page = "http://localhost:3000/settings/branding";
const base = { state: { __NA: true }, hrefNow: page, guardHref: page, bypass: false, swallow: false, dialogOpen: false };

describe("classifyPopstate", () => {
  it("one Back from the sentinel lands on the page itself: ask", () => {
    expect(classifyPopstate(base)).toBe("prompt");
  });
  it("landing on the sentinel (Forward after Back, or the guard re-pushing) is swallowed, never asked about", () => {
    expect(classifyPopstate({ ...base, state: { __NA: true, [GUARD_KEY]: true } })).toBe("swallow");
  });
  it("the guard's own pops are swallowed whatever the state", () => {
    expect(classifyPopstate({ ...base, swallow: true })).toBe("swallow");
    expect(classifyPopstate({ ...base, swallow: true, state: null, hrefNow: "http://localhost:3000/other" })).toBe("swallow");
  });
  it("a confirmed leave passes to the app (no second prompt)", () => {
    expect(classifyPopstate({ ...base, bypass: true, hrefNow: "http://localhost:3000/previous" })).toBe("pass");
    expect(classifyPopstate({ ...base, bypass: true })).toBe("pass");
  });
  it("a multi-step jump from the history menu lands elsewhere and is left to the app", () => {
    expect(classifyPopstate({ ...base, hrefNow: "http://localhost:3000/performance" })).toBe("pass");
  });
  it("Back pressed again while the question is open is undone, not allowed to leave the page unconfirmed", () => {
    expect(classifyPopstate({ ...base, hrefNow: "http://localhost:3000/performance", dialogOpen: true })).toBe("restore");
  });
  it("a confirmed leave still wins over an open question, and the guard's own pops over both", () => {
    expect(classifyPopstate({ ...base, hrefNow: "http://localhost:3000/performance", dialogOpen: true, bypass: true })).toBe("pass");
    expect(classifyPopstate({ ...base, hrefNow: "http://localhost:3000/performance", dialogOpen: true, swallow: true })).toBe("swallow");
  });
});

describe("isGuardEntry", () => {
  it("recognises only the sentinel", () => {
    expect(isGuardEntry({ [GUARD_KEY]: true })).toBe(true);
    for (const v of [null, undefined, {}, { [GUARD_KEY]: false }, "x", 1]) expect(isGuardEntry(v)).toBe(false);
  });
});

describe("linkLeavesPage", () => {
  const here = { href: `${page}?tab=x`, origin: "http://localhost:3000" };
  const link = (href: string, extra: Partial<{ target: string; download: boolean }> = {}) => ({ href, target: "", download: false, ...extra });
  it("holds links to other pages, same-site or not", () => {
    expect(linkLeavesPage(link("/settings"), here)).toBe(true);
    expect(linkLeavesPage(link("http://localhost:3000/settings/users"), here)).toBe(true);
    expect(linkLeavesPage(link("https://example.com/"), here)).toBe(true);
    expect(linkLeavesPage(link(`${page}?tab=y`), here)).toBe(true);
  });
  it("lets the same page, in-page anchors, new tabs, downloads and non-web links through", () => {
    expect(linkLeavesPage(link(`${page}?tab=x`), here)).toBe(false);
    expect(linkLeavesPage(link(`${page}?tab=x#section`), here)).toBe(false);
    expect(linkLeavesPage(link("/settings", { target: "_blank" }), here)).toBe(false);
    expect(linkLeavesPage(link("/file.csv", { download: true }), here)).toBe(false);
    expect(linkLeavesPage(link("mailto:a@b.c"), here)).toBe(false);
    expect(linkLeavesPage(link("javascript:void(0)"), here)).toBe(false);
  });
});
