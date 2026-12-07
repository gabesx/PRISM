import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_TIMEZONE, countInclusiveYmd, createLocalDateStr, enumerateInclusiveYmd, localDateStr, todayStr } from "@/lib/performance/dates";

/**
 * Exact-output regression for the two date helpers that were rewritten for speed. The ORIGINAL implementations are kept
 * here verbatim as oracles; the new code must agree with them on every input below, not just on hand-picked examples.
 */

// ---- the code as it was before (do not "improve" these: they are the reference) ----
const legacyToUtc = (s: string) => new Date(`${s}T00:00:00Z`);
const legacyDateStr = (d: Date) => d.toISOString().slice(0, 10);
function legacyEnumerateLength(start: string, end: string): number {
  if (end < start) return 0;
  let n = 0;
  const d = legacyToUtc(start);
  const endDate = legacyToUtc(end);
  while (d <= endDate) {
    n++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return n;
}
const legacyLocalDateStr = (d: Date, timeZone: string) => d.toLocaleDateString("en-CA", { timeZone });

const ymd = (ms: number) => legacyDateStr(new Date(ms));
const DAY = 86_400_000;

/** Deterministic pseudo-random numbers (mulberry32), so a failure is reproducible. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("countInclusiveYmd === enumerateInclusiveYmd(...).length", () => {
  it("matches hand-computed counts (independent of the oracle)", () => {
    const cases: [string, string, number][] = [
      ["2026-07-01", "2026-07-01", 1], // same day
      ["2026-07-01", "2026-07-02", 2],
      ["2024-02-28", "2024-03-01", 3], // 2024 is a leap year: Feb 28, 29, Mar 1
      ["2023-02-28", "2023-03-01", 2], // 2023 is not
      ["1900-02-28", "1900-03-01", 2], // divisible by 100, not by 400: not a leap year
      ["2000-02-28", "2000-03-01", 3], // divisible by 400: a leap year
      ["2025-12-31", "2026-01-01", 2], // year boundary
      ["2024-01-01", "2024-12-31", 366],
      ["2025-01-01", "2025-12-31", 365],
      ["2026-03-07", "2026-03-09", 3], // US DST start weekend: UTC days are always 24 h
      ["2026-10-24", "2026-10-26", 3], // EU DST end weekend
      ["2026-07-02", "2026-07-01", 0], // reversed
      ["0001-01-01", "9999-12-31", 3_652_059], // Rata Die of 9999-12-31
    ];
    for (const [a, b, n] of cases) expect(countInclusiveYmd(a, b), `${a}..${b}`).toBe(n);
  });

  it("agrees with the oracle on every start/end pair around a leap-day and year boundary", () => {
    const from = Date.UTC(2023, 11, 20);
    const starts = Array.from({ length: 82 }, (_, i) => ymd(from + i * DAY));
    const ends = Array.from({ length: 92 }, (_, i) => ymd(from - 5 * DAY + i * DAY)); // includes ends before the start
    for (const s of starts) for (const e of ends) expect(countInclusiveYmd(s, e), `${s}..${e}`).toBe(legacyEnumerateLength(s, e));
  });

  it("agrees with the oracle on random ranges from 1900 to 2100: 3000 of up to ~2 years, 40 of up to 200 years", () => {
    // The oracle walks day by day (the cost this change removes), so very long ranges are sampled sparingly.
    const next = rng(20261115);
    const lo = Date.UTC(1900, 0, 1);
    const span = Date.UTC(2100, 11, 31) - lo;
    for (let i = 0; i < 3000; i++) {
      const start = lo + Math.floor(next() * span);
      const a = ymd(start);
      const b = ymd(start + Math.floor((next() - 0.1) * 800 * DAY)); // ~10% of ends fall before the start
      expect(countInclusiveYmd(a, b), `${a}..${b}`).toBe(legacyEnumerateLength(a, b));
    }
    for (let i = 0; i < 40; i++) {
      const a = ymd(lo + Math.floor(next() * span));
      const b = ymd(lo + Math.floor(next() * span));
      expect(countInclusiveYmd(a, b), `${a}..${b}`).toBe(legacyEnumerateLength(a, b));
    }
  }, 30_000);

  it("agrees with the oracle over the extreme calendar range", () => {
    expect(countInclusiveYmd("0001-01-01", "9999-12-31")).toBe(legacyEnumerateLength("0001-01-01", "9999-12-31"));
    expect(countInclusiveYmd("1900-01-01", "2100-12-31")).toBe(legacyEnumerateLength("1900-01-01", "2100-12-31"));
  }, 30_000);

  it("agrees with the oracle on invalid and malformed input (the answer is 0, not a throw)", () => {
    const inputs = ["", " ", "x", "abc", "2026-13-01", "2026-00-10", "2026-02-30", "2026-02-31", "2026-7-1", "2026-07-1", " 2026-07-01", "2026-07-01 ", "2026-07-01T00:00", "20260701", "2026/07/01", "NaN", "undefined", "+002026-07-01", "-000001-01-01", "2026-07-01"];
    for (const a of inputs) for (const b of inputs) expect(countInclusiveYmd(a, b), JSON.stringify([a, b])).toBe(legacyEnumerateLength(a, b));
  });

  it("is a non-negative integer, and the real enumerator still returns the same length", () => {
    for (const [a, b] of [["2026-01-01", "2026-03-15"], ["2026-03-15", "2026-01-01"], ["2026-01-01", "2026-01-01"]]) {
      const n = countInclusiveYmd(a, b);
      expect(Number.isInteger(n) && n >= 0).toBe(true);
      expect(enumerateInclusiveYmd(a, b)).toHaveLength(n);
    }
  });
});

describe("createLocalDateStr === toLocaleDateString('en-CA', { timeZone })", () => {
  const ZONES = ["Asia/Jakarta", "UTC", "America/New_York", "Europe/London", "Australia/Lord_Howe", "Asia/Kolkata", "Asia/Kathmandu", "Pacific/Kiritimati", "Pacific/Pago_Pago"];

  it.each(ZONES)("%s: hourly across a whole leap year (2024), local midnights and the year edges included", (tz) => {
    const fmt = createLocalDateStr(tz);
    const from = Date.UTC(2023, 11, 31, 0);
    for (let h = 0; h < 8784 + 48; h++) {
      const d = new Date(from + h * 3_600_000);
      expect(fmt(d), `${tz} ${d.toISOString()}`).toBe(legacyLocalDateStr(d, tz));
    }
  });

  it("agrees across DST transitions, minute by minute, in zones that observe it (incl. a 30-minute shift)", () => {
    const transitions: [string, string][] = [
      ["America/New_York", "2024-03-10T07:00:00Z"],
      ["America/New_York", "2024-11-03T06:00:00Z"],
      ["America/New_York", "2026-03-08T07:00:00Z"],
      ["Europe/London", "2024-03-31T01:00:00Z"],
      ["Europe/London", "2024-10-27T01:00:00Z"],
      ["Australia/Lord_Howe", "2024-04-06T15:00:00Z"],
      ["Australia/Lord_Howe", "2024-10-05T15:30:00Z"],
    ];
    for (const [tz, iso] of transitions) {
      const fmt = createLocalDateStr(tz);
      const t0 = Date.parse(iso);
      for (let m = -180; m <= 180; m += 5) {
        const d = new Date(t0 + m * 60_000);
        expect(fmt(d), `${tz} ${d.toISOString()}`).toBe(legacyLocalDateStr(d, tz));
      }
    }
  });

  it("agrees at Asia/Jakarta's midnight, to the millisecond (UTC+7: 17:00Z is the next local day)", () => {
    const fmt = createLocalDateStr("Asia/Jakarta");
    const cases: [string, string][] = [
      ["2026-12-31T16:59:59.999Z", "2026-12-31"],
      ["2026-12-31T17:00:00.000Z", "2027-01-01"],
      ["2024-02-28T16:59:59.999Z", "2024-02-28"],
      ["2024-02-28T17:00:00.000Z", "2024-02-29"], // the leap day exists
      ["2024-02-29T17:00:00.000Z", "2024-03-01"],
      ["2023-02-28T17:00:00.000Z", "2023-03-01"], // and in 2023 it does not
    ];
    for (const [iso, expected] of cases) {
      const d = new Date(iso);
      expect(fmt(d), iso).toBe(expected);
      expect(legacyLocalDateStr(d, "Asia/Jakarta"), `oracle ${iso}`).toBe(expected);
    }
  });

  it("agrees on 6000 random instants between 1900 and 2100, including before the epoch and fractional milliseconds", () => {
    const next = rng(7);
    const lo = Date.UTC(1900, 0, 1);
    const span = Date.UTC(2100, 11, 31) - lo;
    for (const tz of ["Asia/Jakarta", "America/New_York", "Pacific/Kiritimati"]) {
      const fmt = createLocalDateStr(tz);
      for (let i = 0; i < 2000; i++) {
        const d = new Date(lo + Math.floor(next() * span));
        expect(fmt(d), `${tz} ${d.toISOString()}`).toBe(legacyLocalDateStr(d, tz));
      }
    }
    const fmt = createLocalDateStr("Asia/Jakarta");
    for (const ms of [0, -1, 1, -86_400_000, 1.9, -0.5, 1_700_000_000_123.9]) {
      const d = new Date(ms);
      expect(fmt(d), `ms=${ms}`).toBe(legacyLocalDateStr(d, "Asia/Jakarta"));
    }
  });

  it("agrees at the extremes of the representable Date range", () => {
    const fmt = createLocalDateStr("Asia/Jakarta");
    for (const ms of [8.64e15, -8.64e15, 8.64e15 - 1, -8.64e15 + 1, Date.UTC(9999, 11, 31, 23, 59, 59), Date.UTC(1, 0, 1)]) {
      const d = new Date(ms);
      expect(fmt(d), `ms=${ms}`).toBe(legacyLocalDateStr(d, "Asia/Jakarta"));
    }
  });

  it("returns 'Invalid Date' for an invalid Date, like the original (format() alone would throw)", () => {
    const bad = new Date(NaN);
    expect(legacyLocalDateStr(bad, "Asia/Jakarta")).toBe("Invalid Date");
    expect(createLocalDateStr("Asia/Jakarta")(bad)).toBe("Invalid Date");
    expect(localDateStr(bad)).toBe("Invalid Date");
  });

  it("an invalid timezone fails at the first real call, not at construction (so a bad APP_TIMEZONE fails where it used to)", () => {
    expect(() => createLocalDateStr("Not/AZone")).not.toThrow();
    const fmt = createLocalDateStr("Not/AZone");
    expect(() => legacyLocalDateStr(new Date(0), "Not/AZone")).toThrow(RangeError);
    expect(() => fmt(new Date(0))).toThrow(RangeError);
    expect(fmt(new Date(NaN))).toBe(legacyLocalDateStr(new Date(NaN), "Not/AZone")); // both "Invalid Date": the date is checked first
  });

  it("builds the Intl.DateTimeFormat once, however many times it is called", () => {
    const Original = Intl.DateTimeFormat;
    let constructed = 0;
    class Counting extends Original {
      constructor(...args: ConstructorParameters<typeof Original>) {
        super(...args);
        constructed++;
      }
    }
    Intl.DateTimeFormat = Counting as typeof Intl.DateTimeFormat;
    try {
      const fmt = createLocalDateStr("Asia/Jakarta");
      expect(constructed).toBe(0); // lazy: nothing is built until the first call
      for (let i = 0; i < 1000; i++) fmt(new Date(i * 86_400_000));
      expect(constructed).toBe(1);
    } finally {
      Intl.DateTimeFormat = Original;
    }
  });

  it("the module's localDateStr uses APP_TIMEZONE and equals the original for it", () => {
    const next = rng(99);
    for (let i = 0; i < 500; i++) {
      const d = new Date(Date.UTC(2000, 0, 1) + Math.floor(next() * 40 * 365 * DAY));
      expect(localDateStr(d)).toBe(legacyLocalDateStr(d, APP_TIMEZONE));
    }
  });
});

describe("todayStr", () => {
  afterEach(() => vi.useRealTimers());

  it("follows the application timezone's calendar day exactly at the boundary", () => {
    vi.useFakeTimers();
    const at = (iso: string) => {
      vi.setSystemTime(new Date(iso));
      return todayStr();
    };
    expect(APP_TIMEZONE).toBe("Asia/Jakarta"); // this suite assumes the default; a different APP_TIMEZONE needs different literals
    expect(at("2026-12-31T16:59:59.999Z")).toBe("2026-12-31");
    expect(at("2026-12-31T17:00:00.000Z")).toBe("2027-01-01");
    expect(at("2024-02-28T17:00:00.000Z")).toBe("2024-02-29");
    expect(at("2026-11-15T07:00:00.000Z")).toBe("2026-11-15");
  });

  it("equals the original expression at arbitrary moments", () => {
    vi.useFakeTimers();
    for (const iso of ["2026-01-01T00:00:00Z", "2026-06-15T12:34:56Z", "2027-02-28T23:59:59Z", "2028-02-29T00:00:00Z"]) {
      vi.setSystemTime(new Date(iso));
      expect(todayStr()).toBe(legacyLocalDateStr(new Date(), APP_TIMEZONE));
    }
  });
});
