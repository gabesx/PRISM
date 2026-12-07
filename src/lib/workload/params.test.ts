import { describe, expect, it } from "vitest";
import { appendFilterValues, buildFilterQuery, pageRangeLabel, parseFilters, parsePaging, readFilterValues } from "./params";

const q = (s: string) => new URLSearchParams(s);

describe("parseFilters (repeated params)", () => {
  it("reads repeated params and keeps values containing commas intact", () => {
    const f = parseFilters(q("project=A&project=B&squad=Core%2C%20Platform&squad=Growth"));
    expect(f.project).toEqual(["A", "B"]);
    expect(f.squad).toEqual(["Core, Platform", "Growth"]);
  });
  it("does not split a single comma-joined param", () => {
    expect(parseFilters(q("project=A,B")).project).toEqual(["A,B"]);
  });
  it("ignores 'all', blanks, control characters and over-long values; dedupes", () => {
    const long = "x".repeat(101);
    const f = parseFilters(q(`status=all&status=&status=%20&status=a%00b&status=${long}&status=Open&status=Open`));
    expect(f.status).toEqual(["Open"]);
    expect(parseFilters(q("")).status).toBeUndefined();
  });
  it("caps the number of values", () => {
    const many = Array.from({ length: 40 }, (_, i) => `type=T${i}`).join("&");
    expect(parseFilters(q(many)).type).toHaveLength(20);
    const eng = Array.from({ length: 80 }, (_, i) => `engineer=${i + 1}`).join("&");
    expect(parseFilters(q(eng)).engineer).toHaveLength(50);
  });
  it("keeps engineer as numeric ids and drops anything else", () => {
    expect(parseFilters(q("engineer=7&engineer=abc&engineer=1.5&engineer=12&engineer=1234567890")).engineer).toEqual([7, 12]);
  });
});

describe("filter query building", () => {
  it("round-trips values with commas, ampersands, equals and unicode", () => {
    const values = { squad: ["Core, Platform", "A&B", "x=y", "Tim é"], project: ["P1"], engineer: ["3", "9"] };
    const s = buildFilterQuery(values);
    const f = parseFilters(q(s));
    expect(f.squad).toEqual(values.squad);
    expect(f.project).toEqual(["P1"]);
    expect(f.engineer).toEqual([3, 9]);
    expect(readFilterValues(q(s)).squad).toEqual(values.squad);
  });
  it("appends to an existing query without dropping its params", () => {
    const p = appendFilterValues(q("start=2026-01-01"), { type: ["Bug, Major"] });
    expect(p.get("start")).toBe("2026-01-01");
    expect(parseFilters(p).type).toEqual(["Bug, Major"]);
  });
});

describe("parsePaging", () => {
  it("defaults to page 1, 50 per page", () => expect(parsePaging(q(""))).toEqual({ page: 1, pageSize: 50 }));
  it("accepts valid integers", () => expect(parsePaging(q("page=3&pageSize=100"))).toEqual({ page: 3, pageSize: 100 }));
  it.each(["page=0", "page=-1", "page=1.5", "page=abc", "pageSize=0", "pageSize=101", "pageSize=x", "page=1e3", "page=99999999999"])("rejects %s", (s) => {
    expect(parsePaging(q(s))).toHaveProperty("error");
  });
});

describe("pageRangeLabel", () => {
  it("formats ranges", () => {
    expect(pageRangeLabel(1, 50, 120)).toBe("1–50 of 120");
    expect(pageRangeLabel(3, 50, 120)).toBe("101–120 of 120");
    expect(pageRangeLabel(1, 50, 0)).toBe("0 of 0");
    expect(pageRangeLabel(9, 50, 120)).toBe("0 of 120");
  });
});
