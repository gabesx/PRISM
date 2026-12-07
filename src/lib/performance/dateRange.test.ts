import { describe, expect, it, vi } from "vitest";
import { parseYmdRange } from "./dateRange";

vi.mock("./dates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./dates")>()),
  todayStr: () => "2026-08-17",
}));

const q = (s: string) => new URLSearchParams(s);

async function messageOf(result: { ok: false; response: Response }) {
  return (await result.response.json()).message;
}

describe("parseYmdRange", () => {
  it("accepts a well-formed range", () => {
    expect(parseYmdRange(q("start_date=2026-07-01&end_date=2026-07-31"))).toEqual({
      ok: true,
      startDate: "2026-07-01",
      endDate: "2026-07-31",
    });
  });

  it("treats a missing end as an open range by default", () => {
    expect(parseYmdRange(q("start_date=2026-07-01"))).toEqual({
      ok: true,
      startDate: "2026-07-01",
      endDate: null,
    });
  });

  // The empty string is what an untouched <input type="date"> submits, so it
  // has to mean "absent" rather than "invalid".
  it("treats an empty end the same as a missing one", () => {
    expect(parseYmdRange(q("start_date=2026-07-01&end_date="))).toEqual({
      ok: true,
      startDate: "2026-07-01",
      endDate: null,
    });
  });

  it("substitutes today when the caller asked for a concrete end", () => {
    expect(parseYmdRange(q("start_date=2026-07-01"), { endDefaultsToToday: true })).toEqual({
      ok: true,
      startDate: "2026-07-01",
      endDate: "2026-08-17",
    });
  });

  it("422s a missing or malformed start", async () => {
    for (const query of ["", "start_date=", "start_date=nonsense", "start_date=2026-13-01", "start_date=07/01/2026"]) {
      const r = parseYmdRange(q(query));
      expect(r.ok, query).toBe(false);
      if (!r.ok) expect(await messageOf(r)).toBe("`start_date` is required (Y-m-d).");
    }
  });

  it("422s a malformed end rather than quietly dropping it", async () => {
    const r = parseYmdRange(q("start_date=2026-07-01&end_date=nonsense"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(await messageOf(r)).toBe("`end_date` must be Y-m-d and ≥ start_date.");
  });

  it("422s an inverted range", () => {
    expect(parseYmdRange(q("start_date=2026-07-31&end_date=2026-07-01")).ok).toBe(false);
  });

  it("allows a single-day range", () => {
    expect(parseYmdRange(q("start_date=2026-07-01&end_date=2026-07-01"))).toMatchObject({
      ok: true,
      endDate: "2026-07-01",
    });
  });

  it("rejects a malformed end even in today-default mode", () => {
    expect(parseYmdRange(q("start_date=2026-07-01&end_date=oops"), { endDefaultsToToday: true }).ok).toBe(false);
  });
});
