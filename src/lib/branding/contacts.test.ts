import { describe, expect, it } from "vitest";
import { canonicalContacts, contactsProblem, normalizeContactUrl, safeContactHref } from "./contacts";
import { changedFields, normalizeDraft, validateDraft, type BrandingDraft } from "./form";
import { DEFAULT_LOGIN_CONFIG } from "./loginDefaults";

describe("normalizeContactUrl", () => {
  it("keeps an empty link empty, turns an email into mailto:, keeps safe links", () => {
    expect(normalizeContactUrl("")).toEqual({ ok: true, url: "" });
    expect(normalizeContactUrl("  hadi@allofresh.id ")).toEqual({ ok: true, url: "mailto:hadi@allofresh.id" });
    expect(normalizeContactUrl("https://chat.google.com/dm/abc")).toEqual({ ok: true, url: "https://chat.google.com/dm/abc" });
    expect(normalizeContactUrl("slack://user?team=T1&id=U2")).toMatchObject({ ok: true });
    expect(normalizeContactUrl("tel:+628123")).toMatchObject({ ok: true });
  });
  it("refuses script and other schemes, and text that is not a link", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "not a link", "ftp://x.test"]) {
      expect(normalizeContactUrl(bad), bad).toMatchObject({ ok: false });
    }
    expect(normalizeContactUrl(`https://x.test/${"a".repeat(300)}`)).toMatchObject({ ok: false });
  });
});

describe("safeContactHref", () => {
  it("returns the href for a safe link and null for anything else, whatever was stored", () => {
    expect(safeContactHref("mailto:a@b.co")).toBe("mailto:a@b.co");
    expect(safeContactHref("javascript:alert(1)")).toBeNull();
    expect(safeContactHref("")).toBeNull();
    expect(safeContactHref(undefined)).toBeNull();
  });
});

describe("contacts list", () => {
  it("drops empty rows and normalises emails", () => {
    expect(canonicalContacts([{ name: " Antia ", url: "a@b.co" }, { name: "", url: "" }])).toEqual([{ name: "Antia", url: "mailto:a@b.co" }]);
  });
  it("needs a name for every row, a valid link when given, and at most 10", () => {
    expect(contactsProblem([{ name: "", url: "https://x.test" }])).toMatch(/add a name/);
    expect(contactsProblem([{ name: "A", url: "javascript:1" }])).toMatch(/Contact 1/);
    expect(contactsProblem([{ name: "A", url: "" }])).toBeNull();
    expect(contactsProblem(Array.from({ length: 11 }, (_, i) => ({ name: `n${i}`, url: "" })))).toMatch(/At most 10/);
  });
});

describe("branding draft with contacts", () => {
  const base = normalizeDraft({
    name: "P", subtitle: "", orgName: "", primaryColor: "#047857", backgroundColor: "#f1f5f9", footer: "", theme: "light",
    ...DEFAULT_LOGIN_CONFIG.content, supportContacts: [],
    mascotMaxMb: 5, mascotAnimated: false, mascotColumns: 8, mascotRows: 11, mascotFps: 6, mascotIdleRow: 0, mascotIdleFrames: 6, mascotActionEnabled: true, mascotActionRow: 3, mascotActionFrames: 4,
  } as unknown as BrandingDraft);
  it("sends the contacts list only when it changed, canonicalised", () => {
    expect(changedFields(base, base)).toEqual({});
    const next = { ...base, supportContacts: [{ name: "Antia", url: "a@b.co" }, { name: "", url: "" }] };
    expect(changedFields(next, base)).toEqual({ "branding.login_support_contacts": [{ name: "Antia", url: "mailto:a@b.co" }] });
    // after a save the draft is canonical, so it is no longer dirty
    expect(changedFields(normalizeDraft(next), normalizeDraft(next))).toEqual({});
  });
  it("flags a bad link on the draft", () => {
    expect(validateDraft({ ...base, supportContacts: [{ name: "A", url: "javascript:1" }] }).supportContacts).toBeDefined();
    expect(validateDraft({ ...base, supportContacts: [{ name: "A", url: "https://x.test" }] }).supportContacts).toBeUndefined();
  });
  it("sends the left-panel switch only when it changed", () => {
    expect(changedFields({ ...base, heroEnabled: false }, base)).toEqual({ "branding.login_hero_enabled": false });
    expect(changedFields(base, base)).toEqual({});
  });
});
