import { describe, expect, it } from "vitest";
import { AA_NORMAL, DEFAULT_PRIMARY, contrastRatio, darken, describeBrandText, focusColor, hexProblem, hoverColor, mutedTextOn, readableOn } from "./color";
import { changedFields, fileProblem, isDirty, previewConfig, validateDraft, type BrandingDraft, type Staged } from "./form";

const base: BrandingDraft = { name: "Performance Dashboard", subtitle: "Sign in to continue", orgName: "", primaryColor: "#047857", backgroundColor: "#f1f5f9", footer: "Allofresh · Performance Module", theme: "light",
  heroEnabled: true, heroBadge: "AlloFresh Performance Portal", heroTitle1: "Momus", heroTitle2: "Performance", heroTagline: "Track analytics.", mascotLabel: "Official Mascot", mascotCaption: "Momus AI Assistant",
  heading: "Sign in", intro: "Pick a method", versionBadge: "", tabSso: "SSO Quick Access", tabPassword: "Email & Password", introSingle: "Sign in to access your dashboard", notice: "", supportContacts: [],
  mascotMaxMb: 5, mascotAnimated: false, mascotColumns: 8, mascotRows: 11, mascotFps: 6, mascotIdleRow: 0, mascotIdleFrames: 6, mascotActionEnabled: true, mascotActionRow: 3, mascotActionFrames: 4 };
const none = new Set<never>();

describe("colour helpers", () => {
  it("the built-in brand colour carries white text at AA", () => {
    expect(DEFAULT_PRIMARY).toBe("#047857");
    expect(contrastRatio(DEFAULT_PRIMARY, "#ffffff")).toBeGreaterThanOrEqual(AA_NORMAL);
    expect(readableOn(DEFAULT_PRIMARY)).toBe("#ffffff");
  });

  it("whatever colour is configured, some label on it is AA: the colour itself is never changed to make it readable", () => {
    let worst = Infinity;
    for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 15) for (let b = 0; b < 256; b += 15) {
      const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      worst = Math.min(worst, contrastRatio(hex, readableOn(hex)));
    }
    expect(worst).toBeGreaterThanOrEqual(AA_NORMAL);
  });

  it("white on dark colours, dark slate on light ones, black only for the mid-tones where slate falls short", () => {
    expect(readableOn("#1a2b3c")).toBe("#ffffff");
    expect(readableOn("#ffff00")).toBe("#0f172a");
    expect(readableOn("#ffffff")).toBe("#0f172a");
    expect(readableOn("#059669")).toBe("#0f172a"); // the old built-in: white would be 3.8:1
    expect(readableOn("#777777")).toBe("#000000"); // white is 4.48:1 and slate 4.0:1 here: only black reaches 4.5
  });

  it("describes the label the admin will get", () => {
    expect(describeBrandText("#1a2b3c")).toMatchObject({ text: "white" });
    expect(describeBrandText("#ffff00")).toMatchObject({ text: "dark" });
    expect(describeBrandText("#ffff00").ratio).toBeGreaterThanOrEqual(AA_NORMAL);
  });

  it("derives a darker hover, and the label stays readable on it", () => {
    expect(hoverColor("#1a2b3c")).toBe(darken("#1a2b3c"));
    for (const c of ["#047857", "#ffff00", "#2e9e5a", "#1a2b3c"]) expect(contrastRatio(hoverColor(c), readableOn(hoverColor(c))), c).toBeGreaterThanOrEqual(AA_NORMAL);
  });

  it("focus rings keep the brand colour where it stands out from the surface, else switch to the surface's ink", () => {
    expect(focusColor("#1a2b3c", "#ffffff")).toBe("#1a2b3c");
    expect(focusColor("#ffff00", "#ffffff")).toBe("#0f172a");
    expect(focusColor("#1a2b3c", "#0f172a")).toBe("#ffffff");
    expect(focusColor("#34d399", "#0f172a")).toBe("#34d399");
  });

  it("footer text is AA against the page colour it sits on", () => {
    for (const bg of ["#f1f5f9", "#dbeafe", "#0b1220", "#1a2b3c", "#808080", "#ffffff"]) expect(contrastRatio(bg, mutedTextOn(bg, "#64748b")), bg).toBeGreaterThanOrEqual(AA_NORMAL);
    expect(mutedTextOn("#ffffff", "#64748b")).toBe("#64748b"); // keeps the preferred tone where it already passes
  });

  it("only the shape of a colour is validated", () => {
    expect(hexProblem("#047857")).toBeNull();
    for (const bad of ["green", "#fff", "#12345g", ""]) expect(hexProblem(bad), bad).toMatch(/hex/);
  });
});

describe("validateDraft", () => {
  it("accepts the built-in defaults", () => expect(validateDraft(base)).toEqual({}));
  it("flags each invalid field with its own message", () => {
    const e = validateDraft({ ...base, name: "  ", subtitle: "x".repeat(101), orgName: "y".repeat(81), footer: "z".repeat(161), primaryColor: "#fff", backgroundColor: "blue" });
    expect(Object.keys(e).sort()).toEqual(["backgroundColor", "footer", "name", "orgName", "primaryColor", "subtitle"]);
    expect(e.name).toMatch(/required/);
  });
  it("lets the subtitle, organisation and footer be empty", () => expect(validateDraft({ ...base, subtitle: "", orgName: "", footer: "" })).toEqual({}));
});

describe("fileProblem (early feedback; the server re-checks the real bytes)", () => {
  const f = (name: string, size: number, type: string) => ({ name, size, type });
  it("accepts allowed types within the size limit", () => {
    expect(fileProblem("logo_light", f("a.png", 1000, "image/png"))).toBeNull();
    expect(fileProblem("favicon", f("a.ico", 1000, "image/x-icon"))).toBeNull();
    expect(fileProblem("favicon", f("a.ico", 1000, "image/vnd.microsoft.icon"))).toBeNull();
  });
  it("rejects SVG, wrong types per kind, empty and oversized files", () => {
    expect(fileProblem("logo_light", f("a.svg", 1000, "image/svg+xml"))).toMatch(/SVG/);
    expect(fileProblem("logo_light", f("a.ico", 1000, "image/x-icon"))).toMatch(/use PNG, JPEG, WEBP/);
    expect(fileProblem("favicon", f("a.jpg", 1000, "image/jpeg"))).toMatch(/PNG, ICO/);
    expect(fileProblem("logo_light", f("a.png", 0, "image/png"))).toMatch(/empty/);
    expect(fileProblem("logo_light", f("a.png", 600 * 1024, "image/png"))).toMatch(/limit is 512 KB/);
  });
});

describe("dirty tracking", () => {
  const staged: Staged = { logo_light: { file: new File(["x"], "l.png"), previewUrl: "blob:x" } };
  it("is clean at rest and ignores whitespace/colour-case noise", () => {
    expect(isDirty(base, base, {}, none)).toBe(false);
    expect(isDirty({ ...base, name: "  Performance Dashboard " , primaryColor: "#047857".toUpperCase() }, base, {}, none)).toBe(false);
  });
  it("is dirty after a field edit, a staged file, or a staged removal; clean again when the edit is undone", () => {
    expect(isDirty({ ...base, name: "Acme" }, base, {}, none)).toBe(true);
    expect(isDirty(base, base, staged, none)).toBe(true);
    expect(isDirty(base, base, {}, new Set(["favicon" as const]))).toBe(true);
    expect(isDirty({ ...base, name: "Acme" }, { ...base, name: "Acme" }, {}, none)).toBe(false);
  });
  it("sends only the fields that changed, under their config keys, normalised", () => {
    expect(changedFields({ ...base, name: " Acme ", primaryColor: "#112233".toUpperCase(), theme: "dark" }, base)).toEqual({ "branding.app_name": "Acme", "branding.primary_color": "#112233", "branding.theme": "dark" });
  });
});

describe("previewConfig", () => {
  const published = { logo_light: "/api/public/brand/logo_light?v=aaaaaaaaaaaa" };
  it("shows the draft, not the saved values", () => {
    const p = previewConfig({ ...base, name: "Acme", primaryColor: "#112233", theme: "dark" }, published, {}, none);
    expect(p.app.name).toBe("Acme");
    expect(p.theme).toMatchObject({ mode: "dark", primaryColor: "#112233" });
    expect(p.assets.logoLight).toBe(published.logo_light);
  });
  it("prefers a picked-but-unsaved file over the published one, and a pending removal over both", () => {
    const staged: Staged = { logo_light: { file: new File(["x"], "l.png"), previewUrl: "blob:abc" } };
    expect(previewConfig(base, published, staged, none).assets.logoLight).toBe("blob:abc");
    expect(previewConfig(base, published, {}, new Set(["logo_light" as const])).assets.logoLight).toBeNull();
  });
  it("falls back to valid colours while a hex value is half-typed, so the preview never breaks", () => {
    const p = previewConfig({ ...base, primaryColor: "#12", backgroundColor: "#" }, {}, {}, none);
    expect(p.theme.primaryColor).toBe("#047857");
    expect(p.theme.backgroundColor).toBe("#f1f5f9");
  });
});

describe("login mascot: size limit and animation settings", () => {
  it("changedFields sends numbers and flags by their registry keys, only when they differ", () => {
    expect(changedFields({ ...base, mascotMaxMb: 8, mascotAnimated: true, mascotFps: 10 }, base)).toEqual({ "branding.mascot_max_mb": 8, "branding.mascot_anim_enabled": true, "branding.mascot_anim_fps": 10 });
    expect(changedFields(base, base)).toEqual({});
  });

  it("the mascot file check uses the administrator's limit, other images keep theirs", () => {
    const sheet = { name: "sheet.png", size: 3.2 * 1024 * 1024, type: "image/png" };
    expect(fileProblem("login_mascot", sheet)).toBeNull(); // default 5 MB
    expect(fileProblem("login_mascot", sheet, 2)).toMatch(/limit is 2048 KB/);
    expect(fileProblem("login_background", sheet, 16)).toMatch(/limit is 1024 KB/);
  });

  it("validates the cap and, only when animation is on, the grid and the clips", () => {
    expect(validateDraft(base)).toEqual({});
    expect(validateDraft({ ...base, mascotMaxMb: 0 }).mascotMaxMb).toBeDefined();
    expect(validateDraft({ ...base, mascotMaxMb: 17 }).mascotMaxMb).toBeDefined();
    expect(validateDraft({ ...base, mascotMaxMb: 2.5 }).mascotMaxMb).toBeDefined();
    expect(validateDraft({ ...base, mascotAnimated: false, mascotColumns: 0 })).toEqual({}); // ignored while off
    expect(validateDraft({ ...base, mascotAnimated: true })).toEqual({});
    const on = { ...base, mascotAnimated: true };
    expect(validateDraft({ ...on, mascotIdleRow: 11 }).mascotIdleRow).toMatch(/Loop row must be from 0 to 10.*11 rows/);
    expect(validateDraft({ ...on, mascotIdleFrames: 9 }).mascotIdleFrames).toMatch(/Loop frames must be from 1 to 8.*8 columns.*raise Columns/);
    expect(validateDraft({ ...on, mascotColumns: 2 }).mascotIdleFrames).toMatch(/1 to 2.*2 columns/); // the case that was hard to read: the message names the grid
    expect(validateDraft({ ...on, mascotActionRow: 12 }).mascotActionRow).toMatch(/Click clip row/);
    expect(validateDraft({ ...on, mascotActionEnabled: false, mascotActionRow: 12 })).toEqual({});
    expect(validateDraft({ ...on, mascotFps: 0 }).mascotFps).toMatch(/Speed/);
    expect(validateDraft({ ...on, mascotColumns: NaN }).mascotColumns).toMatch(/Columns/);
  });

  it("the preview animates only with animation on and a picture whose size is known", () => {
    const published = { login_mascot: "/api/public/brand/login_mascot?v=abcdef012345" };
    const on = { ...base, mascotAnimated: true };
    expect(previewConfig(base, published, {}, none, { width: 1536, height: 2288 }).mascotAnim).toBeNull();
    expect(previewConfig(on, {}, {}, none, { width: 1536, height: 2288 }).mascotAnim).toBeNull(); // no picture
    expect(previewConfig(on, published, {}, none, null).mascotAnim).toBeNull(); // size not known yet
    expect(previewConfig(on, published, {}, none, { width: 1536, height: 2288 }).mascotAnim).toEqual({
      columns: 8, rows: 11, fps: 6, width: 1536, height: 2288, idle: { row: 0, frames: 6 }, action: { row: 3, frames: 4 },
    });
    expect(previewConfig({ ...on, mascotActionEnabled: false }, published, {}, none, { width: 1536, height: 2288 }).mascotAnim?.action).toBeNull();
  });
});
