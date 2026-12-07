import { describe, expect, it } from "vitest";
import { parseIsoUtc } from "./isoTime";

describe("parseIsoUtc", () => {
  it("accepts exactly what the application writes", () => {
    const d = parseIsoUtc("2026-11-09T04:00:00.000Z");
    expect(d?.toISOString()).toBe("2026-11-09T04:00:00.000Z");
  });
  it.each([12345, 0, null, undefined, {}, [], true, "", "2026", "2026-11-09", "Nov 9 2026", "2026-11-09T04:00:00Z", "2026-11-09T04:00:00.000+07:00", "2026-11-09 04:00:00.000Z", "2026-13-40T99:00:00.000Z", "2026-02-30T04:00:00.000Z", " 2026-11-09T04:00:00.000Z", "2026-11-09T04:00:00.000Z\n"])("rejects %j", (v) => {
    expect(parseIsoUtc(v)).toBeNull();
  });
});
