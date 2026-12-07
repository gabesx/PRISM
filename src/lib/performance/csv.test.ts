import { describe, expect, it } from "vitest";
import { escapeCsvCell, toCsv } from "./csv";

describe("escapeCsvCell", () => {
  it("quotes cells with commas, quotes and newlines", () => {
    expect(escapeCsvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
  });

  it("passes plain text, numbers, booleans and empties through", () => {
    expect(escapeCsvCell("hello")).toBe("hello");
    expect(escapeCsvCell(-3.5)).toBe("-3.5");
    expect(escapeCsvCell(true)).toBe("true");
    expect(escapeCsvCell(null)).toBe("");
  });

  it.each([
    ["=HYPERLINK(\"http://evil\",\"x\")", "'=HYPERLINK"],
    ["+SUM(A1)", "'+SUM(A1)"],
    ["-2+3", "'-2+3"],
    ["@cmd", "'@cmd"],
    ["\tcmd", "'\tcmd"],
  ])("defuses formula-looking text %s", (input, startsWith) => {
    expect(escapeCsvCell(input).replace(/^"/, "").startsWith(startsWith)).toBe(true);
  });

  it("keeps numeric strings intact", () => {
    expect(escapeCsvCell("-12")).toBe("-12");
    expect(escapeCsvCell("+3.5")).toBe("+3.5");
  });

  it("applies to every row in toCsv", () => {
    expect(toCsv(["summary"], [{ summary: "=1+1" }])).toBe("summary\r\n'=1+1\r\n");
  });
});
