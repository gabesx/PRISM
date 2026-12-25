import { describe, expect, it } from "vitest";
import { placeAbove, placeBelow } from "./popoverPlacement";

const at = (left: number, top: number) => ({ left, top, right: left + 36, bottom: top + 36 });

describe("placeBelow", () => {
  it("opens under the button and may be as tall as the room that is left", () => {
    expect(placeBelow(at(200, 20), { width: 1280, height: 800 }, 352, "left")).toEqual({ top: 64, left: 200, maxHeight: 720 });
  });
  it("never reaches past the bottom of a short window", () => {
    const p = placeBelow(at(200, 20), { width: 1280, height: 420 }, 352, "left");
    expect(p.top! + p.maxHeight).toBeLessThanOrEqual(420 - 16);
    expect(p.maxHeight).toBeGreaterThanOrEqual(120);
  });
  it("stays inside a phone's width on both sides", () => {
    for (const align of ["left", "right"] as const) for (const x of [0, 330]) {
      const p = placeBelow(at(x, 20), { width: 375, height: 700 }, 352, align);
      expect(p.left).toBeGreaterThanOrEqual(16);
      expect(p.left + Math.min(352, 375 - 32)).toBeLessThanOrEqual(375 - 16);
    }
  });
});

describe("placeAbove", () => {
  it("opens above the button and never past the top of the window", () => {
    expect(placeAbove(at(20, 740), { width: 1280, height: 800 }, 320)).toEqual({ bottom: 68, left: 20, maxHeight: 716 });
    const p = placeAbove(at(20, 30), { width: 1280, height: 300 }, 320); // no room above: it covers the button instead
    expect(p.maxHeight).toBeGreaterThanOrEqual(120);
    expect(300 - p.bottom! - p.maxHeight).toBeGreaterThanOrEqual(16);
  });
});
