import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/performance/dates", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/performance/dates")>();
  return {
    ...original,
    enumerateInclusiveYmd: (startDate: string, endDate: string) => {
      if (endDate === "9026-01-06") {
        throw new Error("huge ranges must be rejected before enumeration");
      }
      return original.enumerateInclusiveYmd(startDate, endDate);
    },
  };
});

import {
  LEAVE_CSV_ERROR_CAP,
  LEAVE_CSV_MAX_BYTES,
  mapCsvLeaveReason,
  matchLeaveCsvPerson,
  parseLeaveCsv,
  type LeaveCsvParseOk,
} from "@/lib/performance/leaveCsv";

const people = [
  { id: 1, name: "TITIS SITI SUHARTINAH" },
  { id: 2, name: "Tika Putri" },
];

function parseOk(csv: string): LeaveCsvParseOk {
  const result = parseLeaveCsv(csv, people);
  expect(result.kind).toBe("ok");
  if (result.kind !== "ok") {
    throw new Error(result.message);
  }
  return result;
}

describe("leave CSV constants", () => {
  it("uses the specified byte and error limits", () => {
    expect(LEAVE_CSV_MAX_BYTES).toBe(1_000_000);
    expect(LEAVE_CSV_ERROR_CAP).toBe(50);
  });
});

describe("mapCsvLeaveReason", () => {
  it.each([
    ["On leave", "annual"],
    ["ON LEAVE", "annual"],
    ["Annual leave", "annual"],
    ["annual", "annual"],
    ["Sick leave", "sick"],
    ["sick", "sick"],
    ["maternity", "maternity"],
    ["other", "other"],
    ["others", "other"],
  ] as const)("maps %s to %s", (raw, expected) => {
    expect(mapCsvLeaveReason(raw)).toBe(expected);
  });

  it.each(["January", "", "holiday"])("rejects %j", (raw) => {
    expect(mapCsvLeaveReason(raw)).toBeNull();
  });
});

describe("matchLeaveCsvPerson", () => {
  it("matches one person by a case-insensitive substring", () => {
    expect(matchLeaveCsvPerson("TITIS", people)).toEqual({ kind: "ok", id: 1 });
  });

  it("matches an exact name", () => {
    expect(matchLeaveCsvPerson("  tika putri  ", people)).toEqual({ kind: "ok", id: 2 });
  });

  it("reports every ambiguous name", () => {
    expect(matchLeaveCsvPerson("ti", people)).toEqual({
      kind: "ambiguous",
      names: ["TITIS SITI SUHARTINAH", "Tika Putri"],
    });
  });

  it("caps ambiguous names at five", () => {
    const matches = Array.from({ length: 7 }, (_, index) => ({
      id: index + 1,
      name: `Person ${index + 1}`,
    }));
    expect(matchLeaveCsvPerson("person", matches)).toEqual({
      kind: "ambiguous",
      names: ["Person 1", "Person 2", "Person 3", "Person 4", "Person 5"],
    });
  });

  it("returns none for an empty query or no match", () => {
    expect(matchLeaveCsvPerson("   ", people)).toEqual({ kind: "none" });
    expect(matchLeaveCsvPerson("unknown", people)).toEqual({ kind: "none" });
  });
});

describe("parseLeaveCsv", () => {
  it("parses the example comma-separated CSV", () => {
    const result = parseOk(
      "Person,From,Until,Reason,Notes\nTITIS,2026-01-06,2026-01-06,On leave,cuti"
    );

    expect(result).toEqual({
      kind: "ok",
      rows: [
        {
          row: 2,
          jiraUserId: 1,
          startDate: "2026-01-06",
          endDate: "2026-01-06",
          reason: "annual",
          otherNote: "cuti",
        },
      ],
      errors: [],
    });
  });

  it("parses tab-separated CSV", () => {
    const result = parseOk(
      "Person\tFrom\tUntil\tReason\tNotes\nTika Putri\t2026-02-01\t2026-02-02\tSick leave\tflu"
    );

    expect(result.rows[0]).toMatchObject({
      jiraUserId: 2,
      startDate: "2026-02-01",
      endDate: "2026-02-02",
      reason: "sick",
      otherNote: "flu",
    });
    expect(result.errors).toEqual([]);
  });

  it("maps columns regardless of order", () => {
    const result = parseOk(
      "Notes,Reason,Until,From,Person\nparental,maternity,2026-03-02,2026-03-01,TITIS"
    );

    expect(result.rows[0]).toMatchObject({
      jiraUserId: 1,
      startDate: "2026-03-01",
      endDate: "2026-03-02",
      reason: "maternity",
      otherNote: "parental",
    });
  });

  it("ignores extra columns", () => {
    const result = parseOk(
      "Person,From,Until,Reason,Notes,Ignored\nTITIS,2026-01-06,2026-01-06,annual,cuti,value"
    );

    expect(result.rows).toHaveLength(1);
    expect(result.errors).toEqual([]);
  });

  it("rejects non-ISO dates", () => {
    const result = parseOk(
      'Person,From,Until,Reason,Notes\nTITIS,"January 6, 2026",2026-01-07,annual,cuti'
    );

    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      { row: 2, message: expect.stringMatching(/From|YYYY-MM-DD|date/i) },
    ]);
  });

  it("rejects an Until date before From", () => {
    const result = parseOk(
      "Person,From,Until,Reason,Notes\nTITIS,2026-01-07,2026-01-06,annual,cuti"
    );

    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      { row: 2, message: expect.stringMatching(/Until|before|From/i) },
    ]);
  });

  it("rejects a 91-day inclusive range", () => {
    const result = parseOk(
      "Person,From,Until,Reason,Notes\nTITIS,2026-01-01,2026-04-01,annual,cuti"
    );

    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      { row: 2, message: expect.stringMatching(/90|range/i) },
    ]);
  });

  it("rejects a range spanning thousands of years without enumerating it", () => {
    const result = parseOk(
      "Person,From,Until,Reason,Notes\nTITIS,2026-01-06,9026-01-06,annual,cuti"
    );

    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      { row: 2, message: expect.stringMatching(/90.*days/i) },
    ]);
  });

  it("keeps valid rows when another row has an unknown reason", () => {
    const result = parseOk(
      [
        "Person,From,Until,Reason,Notes",
        "TITIS,2026-01-06,2026-01-06,January,cuti",
        "Tika Putri,2026-01-07,2026-01-07,annual,holiday",
      ].join("\n")
    );

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ row: 3, jiraUserId: 2 });
    expect(result.errors).toEqual([
      { row: 2, message: expect.stringMatching(/reason/i) },
    ]);
  });

  it("requires notes for other leave", () => {
    const result = parseOk(
      "Person,From,Until,Reason,Notes\nTITIS,2026-01-06,2026-01-06,other,"
    );

    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      { row: 2, message: expect.stringMatching(/note|otherNote/i) },
    ]);
  });

  it("rejects an empty Person", () => {
    const result = parseOk(
      "Person,From,Until,Reason,Notes\n,2026-01-06,2026-01-06,annual,cuti"
    );

    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      { row: 2, message: expect.stringMatching(/person/i) },
    ]);
  });

  it("reports missing and ambiguous people", () => {
    const result = parseOk(
      [
        "Person,From,Until,Reason,Notes",
        "Nobody,2026-01-06,2026-01-06,annual,cuti",
        "ti,2026-01-07,2026-01-07,annual,cuti",
      ].join("\n")
    );

    expect(result.rows).toEqual([]);
    expect(result.errors[0]).toMatchObject({
      row: 2,
      message: expect.stringMatching(/not found|person/i),
    });
    expect(result.errors[1]).toMatchObject({
      row: 3,
      message: expect.stringMatching(/ambiguous|matches.*2|TITIS/i),
    });
  });

  it("strips a UTF-8 BOM from the header", () => {
    const result = parseOk(
      "\uFEFFPerson,From,Until,Reason,Notes\nTITIS,2026-01-06,2026-01-06,annual,cuti"
    );

    expect(result.rows).toHaveLength(1);
    expect(result.errors).toEqual([]);
  });

  it("parses quoted commas and escaped quotes in Notes", () => {
    const result = parseOk(
      'Person,From,Until,Reason,Notes\nTITIS,2026-01-06,2026-01-06,annual,"cuti, ""urgent"""'
    );

    expect(result.rows[0].otherNote).toBe('cuti, "urgent"');
  });

  it("parses quoted newlines and preserves the next record line number", () => {
    const result = parseOk(
      [
        "Person,From,Until,Reason,Notes",
        'TITIS,2026-01-06,2026-01-06,annual,"first',
        'second"',
        "Tika Putri,2026-01-07,2026-01-07,annual,holiday",
      ].join("\n")
    );

    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({ row: 2, otherNote: "first\nsecond" });
    expect(result.rows[1]).toMatchObject({ row: 4, jiraUserId: 2 });
  });

  it("returns a header error when required columns are missing", () => {
    expect(parseLeaveCsv("Person,From,Until\nTITIS,2026-01-06,2026-01-06", people)).toEqual({
      kind: "header",
      message: expect.stringMatching(/Person|From|Until|Reason|Notes/i),
    });
  });

  it("uses the first non-empty line as the header and skips empty data lines", () => {
    const result = parseOk(
      "\n\nPerson,From,Until,Reason,Notes\n\nTITIS,2026-01-06,2026-01-06,annual,cuti\n"
    );

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].row).toBe(5);
    expect(result.errors).toEqual([]);
  });

  it("keeps duplicate valid rows in file order", () => {
    const row = "TITIS,2026-01-06,2026-01-06,annual,cuti";
    const result = parseOk(`Person,From,Until,Reason,Notes\n${row}\n${row}`);

    expect(result.rows.map(({ row: line }) => line)).toEqual([2, 3]);
    expect(result.errors).toEqual([]);
  });

  it("rejects notes longer than the shared note limit", () => {
    const result = parseOk(
      `Person,From,Until,Reason,Notes\nTITIS,2026-01-06,2026-01-06,annual,${"a".repeat(81)}`
    );

    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      { row: 2, message: expect.stringMatching(/80|note/i) },
    ]);
  });
});
