import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv";

describe("parseCsv", () => {
  it("reads quoted fields, doubled quotes, embedded commas and newlines, CRLF and a BOM", () => {
    const { rows } = parseCsv('﻿name,note\r\n"Smith, J","says ""hi"""\r\n"two\nlines",x\r\n');
    expect(rows).toEqual([["name", "note"], ["Smith, J", 'says "hi"'], ["two\nlines", "x"]]);
  });
  it("reads tab-separated text and a last line with no newline", () => {
    expect(parseCsv("a\tb\n1\t2", "\t").rows).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("stops at the row limit and says so", () => {
    const big = Array.from({ length: 1500 }, (_, i) => `r${i},1`).join("\n");
    const r = parseCsv(big);
    expect(r.rows.length).toBe(1000);
    expect(r.truncated).toBe(true);
  });
});
