import { LineCapStyle, PDFDocument, rgb, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { dayNumber, niceMax, pickTicks } from "../chartMath";
import { loadFonts, measure, TextWarnings, widthOf, wrapText, type FontSet, type FontStyle, type Line } from "./text";

// A small page-layout engine on top of pdf-lib: flowing text, bullets, tables whose header repeats on every page, callouts,
// stat cards and vector line charts. `y` is the distance from the top of the page to the next free line, so the code reads
// top to bottom; the PDF's own coordinates (from the bottom) are only used when drawing.

export const A4 = { w: 595.28, h: 841.89 };
export const MARGIN = { x: 44, top: 98, bottom: 64 };
export const CONTENT_W = A4.w - 2 * MARGIN.x;

const hex = (value: string): RGB => rgb(parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255);

export const COLORS = {
  navy: hex("#14294B"),
  bar: hex("#2D4A73"),
  green: hex("#2DB36B"),
  greenSoft: hex("#E3F5EA"),
  text: hex("#1F2937"),
  muted: hex("#64748B"),
  rule: hex("#C7D2E0"),
  ruleSoft: hex("#E2E8F0"),
  headFill: hex("#DCE6F2"),
  labelFill: hex("#EEF3F9"),
  zebra: hex("#F7F9FC"),
  white: hex("#FFFFFF"),
  warnFill: hex("#FFF7E0"),
  warnEdge: hex("#E0A800"),
  infoFill: hex("#EAF2FD"),
  infoEdge: hex("#3B82F6"),
  red: hex("#DC2626"),
  amber: hex("#D97706"),
  blue: hex("#2563EB"),
  slate: hex("#475569"),
  okGreen: hex("#15803D"),
};

export type Align = "left" | "right" | "center";
export type CellSpec = { text?: string; bullets?: string[]; color?: RGB; bold?: boolean; italic?: boolean; align?: Align; fill?: RGB };
export type Cell = string | number | null | undefined | CellSpec;
export type Column = { header: string; width: number; align?: Align };
export type Series = { name: string; color: RGB; points: { date: string; value: number }[] };

const LH = 1.38; // line height as a multiple of the font size

const asSpec = (cell: Cell): CellSpec => (cell !== null && typeof cell === "object" ? cell : { text: cell === null || cell === undefined || cell === "" ? "—" : String(cell) });

/** Rounded rectangle as an SVG path with its top-left corner at (0, 0). */
const roundedRect = (w: number, h: number, r: number) =>
  `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`;

export class PdfBuilder {
  readonly pages: PDFPage[] = [];
  readonly warnings = new TextWarnings();
  readonly toc: { label: string; page: number }[] = [];
  y: number = MARGIN.top;

  private constructor(
    readonly doc: PDFDocument,
    readonly fonts: FontSet
  ) {}

  static async create(): Promise<PdfBuilder> {
    const doc = await PDFDocument.create();
    return new PdfBuilder(doc, await loadFonts(doc));
  }

  get page(): PDFPage {
    return this.pages[this.pages.length - 1];
  }

  addPage(): PDFPage {
    const page = this.doc.addPage([A4.w, A4.h]);
    this.pages.push(page);
    this.y = MARGIN.top;
    return page;
  }

  remaining(): number {
    return A4.h - MARGIN.bottom - this.y;
  }

  /** Start a new page when fewer than `h` points are left. Never leaves a page empty: a fresh page is only added from a non-empty one. */
  ensure(h: number) {
    if (h > this.remaining() && this.y > MARGIN.top + 0.5) this.addPage();
  }

  space(h: number) {
    this.y += h;
  }

  // ---------- drawing primitives ----------

  text(page: PDFPage, text: string, x: number, yTop: number, size: number, opts: { style?: FontStyle; color?: RGB; align?: Align; width?: number } = {}) {
    const lines = wrapText(text, opts.style ?? "regular", size, Number.POSITIVE_INFINITY, this.fonts, this.warnings);
    const line = lines[0] ?? { runs: [], width: 0 };
    this.line(page, line, x, yTop, size, opts);
  }

  line(page: PDFPage, line: Line, x: number, yTop: number, size: number, opts: { color?: RGB; align?: Align; width?: number } = {}) {
    let cx = x;
    if (opts.align === "right") cx = x + (opts.width ?? 0) - line.width;
    else if (opts.align === "center") cx = x + ((opts.width ?? 0) - line.width) / 2;
    const baseline = A4.h - (yTop + size * 0.95 + (size * LH - size) / 2);
    for (const run of line.runs) {
      page.drawText(run.text, { x: cx, y: baseline, size, font: run.font, color: opts.color ?? COLORS.text });
      cx += widthOf(run.font, run.text, size);
    }
  }

  rect(page: PDFPage, x: number, yTop: number, w: number, h: number, opts: { fill?: RGB; border?: RGB; borderWidth?: number; radius?: number } = {}) {
    if (opts.radius) {
      page.drawSvgPath(roundedRect(w, h, opts.radius), { x, y: A4.h - yTop, color: opts.fill, borderColor: opts.border, borderWidth: opts.border ? (opts.borderWidth ?? 0.6) : undefined });
    } else {
      page.drawRectangle({ x, y: A4.h - yTop - h, width: w, height: h, color: opts.fill, borderColor: opts.border, borderWidth: opts.border ? (opts.borderWidth ?? 0.6) : undefined });
    }
  }

  hline(page: PDFPage, x1: number, x2: number, yTop: number, color: RGB = COLORS.rule, thickness = 0.6) {
    page.drawLine({ start: { x: x1, y: A4.h - yTop }, end: { x: x2, y: A4.h - yTop }, thickness, color });
  }

  // ---------- flowing content ----------

  paragraph(text: string, opts: { size?: number; style?: FontStyle; color?: RGB; gap?: number; indent?: number } = {}) {
    const size = opts.size ?? 9.5;
    const indent = opts.indent ?? 0;
    const lines = wrapText(text, opts.style ?? "regular", size, CONTENT_W - indent, this.fonts, this.warnings);
    for (const line of lines) {
      this.ensure(size * LH);
      this.line(this.page, line, MARGIN.x + indent, this.y, size, { color: opts.color });
      this.y += size * LH;
    }
    this.y += opts.gap ?? 6;
  }

  muted(text: string) {
    this.paragraph(text, { style: "italic", color: COLORS.muted });
  }

  bullets(items: string[], opts: { size?: number; gap?: number } = {}) {
    const size = opts.size ?? 9.5;
    const indent = 14;
    for (const item of items) {
      const lines = wrapText(item, "regular", size, CONTENT_W - indent, this.fonts, this.warnings);
      lines.forEach((line, i) => {
        this.ensure(size * LH);
        if (i === 0) this.page.drawCircle({ x: MARGIN.x + 5, y: A4.h - (this.y + (size * LH) / 2), size: 1.6, color: COLORS.slate });
        this.line(this.page, line, MARGIN.x + indent, this.y, size);
        this.y += size * LH;
      });
      this.y += 2.5;
    }
    this.y += opts.gap ?? 4;
  }

  subheading(text: string) {
    this.ensure(44);
    this.line(this.page, this.single(text, "bold", 10.5), MARGIN.x, this.y, 10.5, { color: COLORS.navy });
    this.y += 10.5 * LH + 3;
  }

  /**
   * The numbered navy bar that opens each section; it is also what the table of contents points at. `keepWith` is how much of
   * the content after it must fit on the same page, so a bar is never left alone at the bottom of a page (a chart needs more
   * room than a paragraph does).
   */
  sectionBar(label: string, keepWith = 70) {
    this.ensure(24 + 10 + keepWith);
    const page = this.page;
    this.rect(page, MARGIN.x, this.y, CONTENT_W, 24, { fill: COLORS.bar, radius: 2.5 });
    this.line(page, this.single(label, "bold", 12), MARGIN.x + 10, this.y + 3.2, 12, { color: COLORS.white });
    this.toc.push({ label, page: this.pages.length });
    this.y += 24 + 10;
  }

  callout(text: string, tone: "info" | "warn", title?: string) {
    const size = 8.8;
    const pad = 8;
    const lines = wrapText(text, "regular", size, CONTENT_W - 2 * pad - 4, this.fonts, this.warnings);
    const titleH = title ? size * LH + 1 : 0;
    const h = pad * 2 + titleH + lines.length * size * LH;
    this.ensure(h + 6);
    const page = this.page;
    const [fill, edge] = tone === "warn" ? [COLORS.warnFill, COLORS.warnEdge] : [COLORS.infoFill, COLORS.infoEdge];
    this.rect(page, MARGIN.x, this.y, CONTENT_W, h, { fill });
    this.rect(page, MARGIN.x, this.y, 3, h, { fill: edge });
    let yy = this.y + pad;
    if (title) {
      this.line(page, this.single(title, "bold", size), MARGIN.x + pad + 4, yy, size, { color: COLORS.navy });
      yy += titleH;
    }
    for (const line of lines) {
      this.line(page, line, MARGIN.x + pad + 4, yy, size);
      yy += size * LH;
    }
    this.y += h + 8;
  }

  statCards(items: { label: string; value: string }[]) {
    const gap = 8;
    const w = (CONTENT_W - gap * (items.length - 1)) / items.length;
    const h = 44;
    this.ensure(h + 10);
    const page = this.page;
    items.forEach((item, i) => {
      const x = MARGIN.x + i * (w + gap);
      this.rect(page, x, this.y, w, h, { fill: COLORS.labelFill, border: COLORS.ruleSoft, radius: 4 });
      this.line(page, this.single(item.label, "regular", 7.5), x + 8, this.y + 6, 7.5, { color: COLORS.muted });
      this.line(page, this.fit(item.value, "bold", 13, w - 16), x + 8, this.y + 20, 13, { color: COLORS.navy });
    });
    this.y += h + 10;
  }

  // ---------- tables ----------

  /**
   * A table. The header row is repeated at the top of each page it continues onto, a row is never split across pages,
   * and a header is never left alone at the bottom of a page. `labelColumn` shades the first column (key/value tables).
   */
  table(opts: { columns: Column[]; rows: Cell[][]; header?: boolean; labelColumn?: boolean; total?: Cell[]; size?: number }) {
    const size = opts.size ?? 8.6;
    const padX = 5;
    const padY = 4;
    const showHeader = opts.header !== false;
    const widths = opts.columns.map((c) => c.width * CONTENT_W);
    const lh = size * LH;

    type Block = { lines: Line[]; bullet: boolean };
    const layout = (cell: Cell, i: number, style: { bold?: boolean }) => {
      const spec = asSpec(cell);
      const inner = widths[i] - 2 * padX;
      const fontStyle: FontStyle = spec.bold || style.bold ? "bold" : spec.italic ? "italic" : "regular";
      const blocks: Block[] = [];
      if (spec.bullets && spec.bullets.length > 0) {
        for (const b of spec.bullets) blocks.push({ lines: wrapText(b, fontStyle, size, inner - 9, this.fonts, this.warnings), bullet: true });
      } else {
        blocks.push({ lines: wrapText(spec.text ?? "—", fontStyle, size, inner, this.fonts, this.warnings), bullet: false });
      }
      const count = blocks.reduce((n, b) => n + b.lines.length, 0);
      return { spec, blocks, height: count * lh + (blocks.length - 1) * 2 + 2 * padY };
    };

    const drawRow = (cells: Cell[], kind: "head" | "body" | "total", index: number) => {
      const style = { bold: kind !== "body" };
      const laid = widths.map((_, i) => layout(cells[i], i, style));
      const height = Math.max(...laid.map((c) => c.height));
      return { laid, height, kind, index };
    };

    const paint = (row: ReturnType<typeof drawRow>) => {
      const page = this.page;
      let x = MARGIN.x;
      row.laid.forEach((cell, i) => {
        const w = widths[i];
        const fill =
          cell.spec.fill ??
          (row.kind === "head" ? COLORS.headFill : row.kind === "total" ? COLORS.bar : opts.labelColumn && i === 0 ? COLORS.labelFill : row.index % 2 === 1 ? COLORS.zebra : undefined);
        this.rect(page, x, this.y, w, row.height, { fill, border: COLORS.rule, borderWidth: 0.5 });
        const color = cell.spec.color ?? (row.kind === "head" ? COLORS.navy : row.kind === "total" ? COLORS.white : COLORS.text);
        const align = cell.spec.align ?? opts.columns[i].align ?? "left";
        let yy = this.y + padY;
        for (const block of cell.blocks) {
          block.lines.forEach((line, li) => {
            const offset = block.bullet ? 9 : 0;
            if (block.bullet && li === 0) page.drawCircle({ x: x + padX + 3, y: A4.h - (yy + lh / 2), size: 1.3, color: COLORS.slate });
            this.line(page, line, x + padX + offset, yy, size, { color, align, width: w - 2 * padX - offset });
            yy += lh;
          });
          yy += 2;
        }
        x += w;
      });
      this.y += row.height;
    };

    const head = showHeader ? drawRow(opts.columns.map((c) => c.header), "head", 0) : null;
    const body = opts.rows.map((cells, i) => drawRow(cells, "body", i));
    const total = opts.total ? drawRow(opts.total, "total", 0) : null;
    const all = [...body, ...(total ? [total] : [])];

    this.ensure((head?.height ?? 0) + (all[0]?.height ?? 0) + 4);
    if (head) paint(head);
    for (const row of all) {
      if (row.height > this.remaining() && this.y > MARGIN.top + 0.5) {
        this.addPage();
        if (head) paint(head);
      }
      paint(row);
    }
    this.y += 10;
  }

  // ---------- charts ----------

  /** A line chart over dates, drawn as vector graphics, with a legend underneath. Returns false when there is nothing to draw. */
  chart(title: string, series: Series[], height = 170): boolean {
    const all = series.flatMap((s) => s.points);
    if (all.length === 0) return false;
    const titleH = 16;
    const legendH = 18;
    this.ensure(titleH + height + legendH + 8);
    const page = this.page;
    this.line(page, this.single(title, "bold", 9.5), MARGIN.x, this.y, 9.5, { color: COLORS.navy });
    const top = this.y + titleH;
    const box = { l: MARGIN.x + 30, r: MARGIN.x + CONTENT_W - 6, t: top + 4, b: top + height - 18 };
    this.rect(page, MARGIN.x, top, CONTENT_W, height, { border: COLORS.ruleSoft });

    const days = all.map((p) => dayNumber(p.date));
    const minDay = Math.min(...days);
    const maxDay = Math.max(...days);
    const yMax = niceMax(Math.max(...all.map((p) => p.value)));
    const x = (date: string) => (maxDay === minDay ? (box.l + box.r) / 2 : box.l + ((dayNumber(date) - minDay) / (maxDay - minDay)) * (box.r - box.l));
    const y = (value: number) => box.b - (value / yMax) * (box.b - box.t);

    for (let i = 0; i <= 4; i++) {
      const value = (yMax / 4) * i;
      this.hline(page, box.l, box.r, y(value), COLORS.ruleSoft, 0.5);
      const label = Number.isInteger(value) ? String(value) : value.toFixed(1);
      this.line(page, this.single(label, "regular", 7), MARGIN.x + 2, y(value) - 4.6, 7, { color: COLORS.muted, align: "right", width: 24 });
    }
    for (const date of pickTicks(all.map((p) => p.date), 6)) {
      const label = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
      const w = measure(label, "regular", 7, this.fonts, this.warnings);
      this.line(page, this.single(label, "regular", 7), Math.min(Math.max(x(date) - w / 2, box.l - 6), box.r - w + 4), box.b + 4, 7, { color: COLORS.muted });
    }
    const dots = all.length / series.length <= 40;
    for (const s of series) {
      const pts = s.points.map((p) => ({ px: x(p.date), py: y(p.value) }));
      for (let i = 1; i < pts.length; i++) {
        page.drawLine({
          start: { x: pts[i - 1].px, y: A4.h - pts[i - 1].py },
          end: { x: pts[i].px, y: A4.h - pts[i].py },
          thickness: 1.5,
          color: s.color,
          lineCap: LineCapStyle.Round,
        });
      }
      if (dots || pts.length === 1) for (const p of pts) page.drawCircle({ x: p.px, y: A4.h - p.py, size: 1.9, color: s.color });
    }

    let lx = MARGIN.x;
    const ly = top + height + 5;
    for (const s of series) {
      page.drawLine({ start: { x: lx, y: A4.h - (ly + 5) }, end: { x: lx + 14, y: A4.h - (ly + 5) }, thickness: 1.8, color: s.color });
      this.line(page, this.single(s.name, "regular", 8), lx + 19, ly, 8, { color: COLORS.slate });
      lx += 19 + measure(s.name, "regular", 8, this.fonts, this.warnings) + 16;
    }
    this.y = top + height + legendH + 6;
    return true;
  }

  // ---------- helpers ----------

  /** One unwrapped line (the text is never broken). */
  single(text: string, style: FontStyle, size: number): Line {
    return wrapText(text, style, size, Number.POSITIVE_INFINITY, this.fonts, this.warnings)[0] ?? { runs: [], width: 0 };
  }

  /** One line cut with an ellipsis if it would be wider than `maxWidth`. */
  fit(text: string, style: FontStyle, size: number, maxWidth: number): Line {
    const full = this.single(text, style, size);
    if (full.width <= maxWidth) return full;
    let cut = text;
    while (cut.length > 1) {
      cut = cut.slice(0, -1);
      const candidate = this.single(`${cut.trimEnd()}…`, style, size);
      if (candidate.width <= maxWidth) return candidate;
    }
    return full;
  }

  async embedLogo(image: { bytes: Uint8Array; kind: "png" | "jpg" } | null): Promise<PDFImage | null> {
    if (!image) return null;
    try {
      return image.kind === "png" ? await this.doc.embedPng(image.bytes) : await this.doc.embedJpg(image.bytes);
    } catch {
      return null; // a damaged logo falls back to the text mark rather than failing the export
    }
  }
}
