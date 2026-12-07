import { describe, expect, it } from "vitest";
import { A4, MARGIN, PdfBuilder, COLORS } from "./layout";

const long = "Pengujian fungsional telah dilaksanakan sesuai rencana namun beberapa skenario regresi tertunda. ".repeat(40);

describe("PdfBuilder flow", () => {
  it("starts a new page when a paragraph does not fit, and never adds an empty page", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    b.paragraph(long);
    b.paragraph(long);
    expect(b.pages.length).toBeGreaterThan(1);
    expect(b.y).toBeGreaterThan(MARGIN.top);
    expect(b.y).toBeLessThanOrEqual(A4.h - MARGIN.bottom);
  });

  it("does not add a page for a block that already starts at the top of a fresh page", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    b.ensure(10_000); // larger than a page: still only the one page, rather than an endless loop of empty pages
    expect(b.pages).toHaveLength(1);
  });

  it("keeps a section bar with its content: the bar moves to the next page together with a tall block", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    b.space(b.remaining() - 60); // leave 60pt, too little for a chart
    b.sectionBar("8. Risk Trend", 215);
    expect(b.pages).toHaveLength(2);
    expect(b.toc).toEqual([{ label: "8. Risk Trend", page: 2 }]);
  });

  it("keeps a short section bar on the page when there is room", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    b.sectionBar("1. Scope");
    expect(b.toc).toEqual([{ label: "1. Scope", page: 1 }]);
    expect(b.pages).toHaveLength(1);
  });
});

describe("PdfBuilder tables", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => [`Row ${i + 1}`, i % 2 ? "" : "value", i]);
  const columns = [
    { header: "Name", width: 0.5 },
    { header: "Value", width: 0.3 },
    { header: "N", width: 0.2, align: "right" as const },
  ];

  it("continues a long table on following pages", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    b.table({ columns, rows: rows(120) });
    expect(b.pages.length).toBeGreaterThanOrEqual(3);
  });

  it("repeats the header row on every page the table continues onto", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    const headerDraws: number[] = [];
    b.pages.forEach(() => {});
    const original = b.rect.bind(b);
    // Header cells are the only ones filled with the header colour.
    b.rect = (page, x, yTop, w, h, opts = {}) => {
      if (opts.fill === COLORS.headFill) headerDraws.push(b.pages.indexOf(page));
      return original(page, x, yTop, w, h, opts);
    };
    b.table({ columns, rows: rows(120) });
    const pagesWithHeader = new Set(headerDraws);
    expect(pagesWithHeader.size).toBe(b.pages.length);
    expect(headerDraws.length).toBe(b.pages.length * columns.length);
  });

  it("never leaves a header alone at the bottom of a page", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    b.space(b.remaining() - 20); // room for a header but not for a header and a row
    const before = b.pages.length;
    b.table({ columns, rows: rows(3) });
    expect(b.pages.length).toBe(before + 1);
  });

  it("wraps a long cell and grows the row instead of clipping it", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    const start = b.y;
    b.table({ columns, rows: [["short", "x", 1]] });
    const short = b.y - start;
    const b2 = await PdfBuilder.create();
    b2.addPage();
    const start2 = b2.y;
    b2.table({ columns, rows: [[long.slice(0, 400), "x", 1]] });
    expect(b2.y - start2).toBeGreaterThan(short + 40);
  });

  it("draws cells with missing values and bullet lists without throwing", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    b.table({
      columns,
      rows: [
        [null, undefined, ""],
        [{ bullets: ["one", "two", long.slice(0, 200)] }, { text: "x", bold: true, color: COLORS.red }, 3],
      ],
      total: ["Total", 1, 2],
    });
    expect(b.pages).toHaveLength(1);
  });
});

describe("PdfBuilder charts", () => {
  it("draws a chart for data and reports false for none", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    const ok = b.chart("T", [{ name: "A", color: COLORS.blue, points: [{ date: "2026-01-01", value: 3 }, { date: "2026-02-01", value: 9 }] }]);
    expect(ok).toBe(true);
    expect(b.chart("Empty", [{ name: "A", color: COLORS.blue, points: [] }])).toBe(false);
  });

  it("copes with a single point, all-zero values and many points", async () => {
    const b = await PdfBuilder.create();
    b.addPage();
    expect(b.chart("one", [{ name: "A", color: COLORS.blue, points: [{ date: "2026-01-01", value: 0 }] }])).toBe(true);
    const many = Array.from({ length: 400 }, (_, i) => ({ date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), value: i }));
    expect(b.chart("many", [{ name: "A", color: COLORS.blue, points: many }])).toBe(true);
  });
});
