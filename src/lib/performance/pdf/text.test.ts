import { PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { cleanText, loadFonts, TextWarnings, toRuns, widthOf, wrapText, type FontSet } from "./text";

let fonts: FontSet;
beforeAll(async () => {
  fonts = await loadFonts(await PDFDocument.create());
});

const flat = (lines: { runs: { text: string }[] }[]) => lines.map((l) => l.runs.map((r) => r.text).join(""));
const cp = (...codes: number[]) => String.fromCodePoint(...codes);

describe("toRuns: every character goes to a font that can draw it", () => {
  it("keeps Indonesian words and accented Latin letters in the text font", () => {
    const w = new TextWarnings();
    const runs = toRuns("Pengujian fungsional café señor Zürich", "regular", fonts, w);
    expect(runs).toHaveLength(1);
    expect(runs[0].font).toBe(fonts.regular);
    expect(w.count).toBe(0);
  });

  it("draws common math symbols, arrows, Greek letters and check marks with the Symbol and Zapf fonts", () => {
    const w = new TextWarnings();
    const symbols = [cp(0x2265), cp(0x2264), cp(0x2260), cp(0x2248), cp(0x00b1), cp(0x2192), cp(0x221e), cp(0x03c0), cp(0x2211)];
    for (const s of symbols) {
      const runs = toRuns(s, "regular", fonts, w);
      expect(runs.map((r) => r.text).join("")).toBe(s);
    }
    expect(toRuns(cp(0x2265), "regular", fonts, w)[0].font).toBe(fonts.symbol);
    expect(toRuns(cp(0x2713), "regular", fonts, w)[0].font).toBe(fonts.zapf);
    expect(w.count).toBe(0);
  });

  it("keeps typographic punctuation in the text font, in bold as well", () => {
    const w = new TextWarnings();
    const text = `${cp(0x201c)}quoted${cp(0x201d)} ${cp(0x2013)} ${cp(0x2014)} ${cp(0x2026)} ${cp(0x2022)}`.replace(/ /g, "");
    expect(toRuns(text, "bold", fonts, w).every((r) => r.font === fonts.bold)).toBe(true);
    expect(w.count).toBe(0);
  });

  it("never swaps an unsupported character for a question mark: it writes a visible code and records it", () => {
    const w = new TextWarnings();
    const emoji = cp(0x1f600);
    const cjk = cp(0x4e2d);
    const out = toRuns(`a${emoji}b${cjk}`, "regular", fonts, w)
      .map((r) => r.text)
      .join("");
    expect(out).toBe("a«U+1F600»b«U+4E2D»");
    expect(out).not.toContain("?");
    expect(w.count).toBe(2);
    expect(w.describe()).toBe("U+1F600, U+4E2D");
  });

  it("draws Cyrillic, Greek and Latin Extended with the bundled Noto Sans, in the matching style", () => {
    expect(fonts.unicode).not.toBeNull();
    for (const style of ["regular", "bold", "italic"] as const) {
      const w = new TextWarnings();
      const text = `${cp(0x0416)}${cp(0x0436)}${cp(0x0141)}${cp(0x0105)}${cp(0x03a9)}`; // Ж ж Ł ą Ω
      const runs = toRuns(text, style, fonts, w);
      expect(w.count).toBe(0);
      expect(runs.map((r) => r.text).join("")).toBe(text);
      expect(runs.some((r) => r.font === fonts.unicode![style])).toBe(true);
    }
  });

  it("keeps Latin text in the built-in font, so existing reports look the same", () => {
    const runs = toRuns("Checkout", "regular", fonts, new TextWarnings());
    expect(runs).toHaveLength(1);
    expect(runs[0].font).toBe(fonts.regular);
  });

  it("counts repeats of the same missing character", () => {
    const w = new TextWarnings();
    toRuns(cp(0x1f600).repeat(3), "regular", fonts, w);
    expect(w.count).toBe(3);
    expect(w.describe()).toBe("U+1F600 (3×)");
  });
});

describe("cleanText", () => {
  it("composes accents, unifies spaces and newlines, and drops invisible and control characters", () => {
    expect(cleanText(`e${cp(0x0301)}`)).toBe(cp(0x00e9));
    expect(cleanText(`a${cp(0xa0)}b\tc`)).toBe("a b c");
    expect(cleanText(`a\r\nb\rc${cp(0x2028)}d`)).toBe("a\nb\nc\nd");
    expect(cleanText(`a${cp(0x200b)}b${cp(0xfeff)}${cp(0xad)}c${cp(0x0007)}`)).toBe("abc");
    expect(cleanText(`non${cp(0x2011)}breaking`)).toBe("non-breaking");
  });
});

describe("widthOf", () => {
  it("is the sum of glyph widths, with no kerning, so it matches what a viewer draws", () => {
    const sum = [..."Testing"].reduce((n, ch) => n + fonts.bold.widthOfTextAtSize(ch, 12), 0);
    expect(widthOf(fonts.bold, "Testing", 12)).toBeCloseTo(sum, 6);
    expect(widthOf(fonts.bold, "Testing", 12)).toBeGreaterThanOrEqual(fonts.bold.widthOfTextAtSize("Testing", 12));
    expect(widthOf(fonts.regular, "", 12)).toBe(0);
  });
});

describe("wrapText", () => {
  const w = () => new TextWarnings();
  const text = "Pengujian fungsional telah dilaksanakan sesuai rencana namun beberapa skenario regresi tertunda";

  it("keeps every line within the width and loses no words", () => {
    const lines = wrapText(text, "regular", 10, 200, fonts, w());
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(200 + 0.001);
    expect(flat(lines).join(" ").replace(/\s+/g, " ")).toBe(text);
  });

  it("breaks a word wider than the line, such as a URL, without losing a character", () => {
    const url = "https://example.atlassian.net/browse/CSE-12345/with/a/really/long/path/that/never/contains/a/space";
    const lines = wrapText(url, "regular", 10, 120, fonts, w());
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(120 + 0.001);
    expect(flat(lines).join("")).toBe(url);
  });

  it("keeps newlines and blank lines, and returns one empty line for no text", () => {
    expect(flat(wrapText("one\n\ntwo", "regular", 10, 300, fonts, w()))).toEqual(["one", "", "two"]);
    expect(wrapText("", "regular", 10, 300, fonts, w())).toHaveLength(1);
  });

  it("measures an unwrapped single line when the width is unlimited", () => {
    const lines = wrapText(text, "bold", 10, Number.POSITIVE_INFINITY, fonts, w());
    expect(lines).toHaveLength(1);
    expect(lines[0].width).toBeCloseTo(widthOf(fonts.bold, text, 10), 4);
  });

  it("wraps mixed-font text (symbols inside a sentence) without exceeding the width", () => {
    const mixed = `Target coverage ${cp(0x2265)} 95% and defects ${cp(0x2264)} 0, delta ${cp(0x2260)} plan ${cp(0x2192)} ok ${cp(0x2713)} done`;
    const lines = wrapText(mixed, "regular", 11, 140, fonts, w());
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(140 + 0.001);
    expect(flat(lines).join(" ").replace(/\s+/g, " ")).toBe(mixed);
  });
});
