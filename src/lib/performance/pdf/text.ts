import fontkit from "@pdf-lib/fontkit";
import { StandardFonts, type PDFDocument, type PDFFont } from "pdf-lib";
import { loadUnicodeFontBytes } from "./unicodeFonts";

// Text for the PDF export. PDF has no font fallback of its own, so each character is placed in the first of four built-in
// fonts that has it: the text font (Latin letters with accents, typographic punctuation), then Noto Sans (Latin Extended,
// Cyrillic, Greek and the math it has, so they match the sans text; embedded as a subset, and only when its files can be
// read), then Symbol (the rest of math and arrows), then Zapf Dingbats (check marks). A character none of them has is never swapped for "?": it is written as «U+XXXX» so the
// reader can see something was there, and it is reported in `warnings`.

export type FontStyle = "regular" | "bold" | "italic";

export type FontSet = {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  symbol: PDFFont;
  zapf: PDFFont;
  /** Noto Sans, last in the fallback order; null when the font files could not be read. */
  unicode: { regular: PDFFont; bold: PDFFont; italic: PDFFont } | null;
  chars: Map<PDFFont, Set<number>>;
};

export type Run = { text: string; font: PDFFont };
export type Line = { runs: Run[]; width: number };

/** Characters that could not be drawn, by code point. Shared across a whole export. */
export class TextWarnings {
  readonly missing = new Map<number, number>();
  add(codePoint: number) {
    this.missing.set(codePoint, (this.missing.get(codePoint) ?? 0) + 1);
  }
  get count(): number {
    let n = 0;
    for (const v of this.missing.values()) n += v;
    return n;
  }
  /** "U+1F600 (2×), U+0416" for a message. */
  describe(limit = 8): string {
    return [...this.missing.entries()]
      .slice(0, limit)
      .map(([cp, n]) => `${formatCodePoint(cp)}${n > 1 ? ` (${n}×)` : ""}`)
      .join(", ");
  }
}

export const formatCodePoint = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;

export async function loadFonts(doc: PDFDocument): Promise<FontSet> {
  const [regular, bold, italic, symbol, zapf] = await Promise.all([
    doc.embedFont(StandardFonts.Helvetica),
    doc.embedFont(StandardFonts.HelveticaBold),
    doc.embedFont(StandardFonts.HelveticaOblique),
    doc.embedFont(StandardFonts.Symbol),
    doc.embedFont(StandardFonts.ZapfDingbats),
  ]);
  const chars = new Map<PDFFont, Set<number>>();
  for (const font of [regular, bold, italic, symbol, zapf]) chars.set(font, new Set(font.getCharacterSet()));

  let unicode: FontSet["unicode"] = null;
  const bytes = await loadUnicodeFontBytes();
  if (bytes) {
    try {
      doc.registerFontkit(fontkit);
      const [r, b, i] = await Promise.all([bytes.regular, bytes.bold, bytes.italic].map((data) => doc.embedFont(data, { subset: true })));
      unicode = { regular: r, bold: b, italic: i };
      for (const font of [r, b, i]) chars.set(font, new Set(font.getCharacterSet()));
    } catch (err) {
      console.warn("PDF Unicode fonts could not be embedded; falling back to the built-in fonts:", err);
    }
  }
  return { regular, bold, italic, symbol, zapf, unicode, chars };
}

const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const NEWLINES = /\r\n?|\u2028|\u2029/g;
const SPACES = /[\u00A0\u2007\u202F\t]/g;
const NON_BREAKING_HYPHEN = /\u2011/g;

/** Make text safe to lay out: composed accents, no invisible or control characters, one kind of space and newline. */
export function cleanText(text: string): string {
  return text
    .normalize("NFC")
    .replace(NEWLINES, "\n")
    .replace(SPACES, " ")
    .replace(NON_BREAKING_HYPHEN, "-")
    .replace(INVISIBLE, "")
    .replace(CONTROL, "");
}

const sizeKey = (style: FontStyle, fonts: FontSet) => (style === "bold" ? fonts.bold : style === "italic" ? fonts.italic : fonts.regular);

/** One word (no spaces) as runs, each in the font that can draw it. */
export function toRuns(word: string, style: FontStyle, fonts: FontSet, warnings: TextWarnings): Run[] {
  const primary = sizeKey(style, fonts);
  const uni = fonts.unicode ? fonts.unicode[style] : null;
  const runs: Run[] = [];
  const push = (text: string, font: PDFFont) => {
    const last = runs[runs.length - 1];
    if (last && last.font === font) last.text += text;
    else runs.push({ text, font });
  };
  for (const ch of word) {
    const cp = ch.codePointAt(0)!;
    if (fonts.chars.get(primary)!.has(cp)) push(ch, primary);
    else if (uni && fonts.chars.get(uni)!.has(cp)) push(ch, uni);
    else if (fonts.chars.get(fonts.symbol)!.has(cp)) push(ch, fonts.symbol);
    else if (fonts.chars.get(fonts.zapf)!.has(cp)) push(ch, fonts.zapf);
    else {
      warnings.add(cp);
      push(`«${formatCodePoint(cp)}»`, primary);
    }
  }
  return runs;
}

const glyphWidths = new WeakMap<PDFFont, Map<string, number>>();

/**
 * Width of text in a font, glyph by glyph. pdf-lib's own measure subtracts kerning, but a PDF viewer draws the string without it,
 * so using that number would put the next word too early and squeeze the space between words. This is what is actually drawn.
 */
export function widthOf(font: PDFFont, text: string, size: number): number {
  let cache = glyphWidths.get(font);
  if (!cache) {
    cache = new Map();
    glyphWidths.set(font, cache);
  }
  let total = 0;
  for (const ch of text) {
    let w = cache.get(ch);
    if (w === undefined) {
      w = font.widthOfTextAtSize(ch, 1000);
      cache.set(ch, w);
    }
    total += w;
  }
  return (total * size) / 1000;
}

export const runsWidth = (runs: Run[], size: number) => runs.reduce((w, r) => w + widthOf(r.font, r.text, size), 0);

/** Split a too-long word (a URL, a hash) into pieces that each fit `maxWidth`. */
function breakWord(runs: Run[], size: number, maxWidth: number): Run[][] {
  const pieces: Run[][] = [];
  let current: Run[] = [];
  let width = 0;
  for (const run of runs) {
    for (const ch of run.text) {
      const w = widthOf(run.font, ch, size);
      if (width + w > maxWidth && current.length > 0) {
        pieces.push(current);
        current = [];
        width = 0;
      }
      const last = current[current.length - 1];
      if (last && last.font === run.font) last.text += ch;
      else current.push({ text: ch, font: run.font });
      width += w;
    }
  }
  if (current.length > 0) pieces.push(current);
  return pieces;
}

/** Wrap text into lines no wider than `maxWidth`. Newlines start a new line; empty lines are kept; long words are broken. */
export function wrapText(text: string, style: FontStyle, size: number, maxWidth: number, fonts: FontSet, warnings: TextWarnings): Line[] {
  const primary = sizeKey(style, fonts);
  const space = widthOf(primary, " ", size);
  const lines: Line[] = [];
  for (const paragraph of cleanText(text).split("\n")) {
    const words = paragraph.split(" ").filter((w) => w !== "");
    if (words.length === 0) {
      lines.push({ runs: [], width: 0 });
      continue;
    }
    let runs: Run[] = [];
    let width = 0;
    const flush = () => {
      lines.push({ runs, width });
      runs = [];
      width = 0;
    };
    for (const word of words) {
      const wordRuns = toRuns(word, style, fonts, warnings);
      const w = runsWidth(wordRuns, size);
      const pieces = w > maxWidth ? breakWord(wordRuns, size, maxWidth) : [wordRuns];
      pieces.forEach((piece, i) => {
        const pw = i === 0 ? w > maxWidth ? runsWidth(piece, size) : w : runsWidth(piece, size);
        const needsSpace = runs.length > 0 && i === 0;
        if (runs.length > 0 && width + (needsSpace ? space : 0) + pw > maxWidth) flush();
        if (runs.length > 0 && i === 0) {
          runs.push({ text: " ", font: primary });
          width += space;
        }
        for (const run of piece) {
          const last = runs[runs.length - 1];
          if (last && last.font === run.font) last.text += run.text;
          else runs.push({ ...run });
        }
        width += pw;
        if (i < pieces.length - 1) flush();
      });
    }
    if (runs.length > 0) flush();
  }
  return lines;
}

/** Width of a single unwrapped line, for right-aligning and centring. */
export function measure(text: string, style: FontStyle, size: number, fonts: FontSet, warnings: TextWarnings): number {
  return wrapText(text, style, size, Number.POSITIVE_INFINITY, fonts, warnings).reduce((m, l) => Math.max(m, l.width), 0);
}
