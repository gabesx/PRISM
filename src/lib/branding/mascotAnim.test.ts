import { describe, expect, it } from "vitest";
import { buildMascotAnim, mascotAnimProblem, type MascotAnimSettings } from "./mascotAnim";

const std: MascotAnimSettings = { enabled: true, columns: 8, rows: 11, fps: 6, idleRow: 0, idleFrames: 6, actionEnabled: true, actionRow: 3, actionFrames: 4 };
const sheet = { width: 1536, height: 2288 };

describe("mascot sprite settings", () => {
  it("the standard 8x11 sheet with idle row 0 and a wave on row 3 is playable", () => {
    expect(mascotAnimProblem(std)).toBeNull();
    expect(buildMascotAnim(std, sheet)).toEqual({ columns: 8, rows: 11, fps: 6, width: 1536, height: 2288, idle: { row: 0, frames: 6 }, action: { row: 3, frames: 4 } });
  });

  it("is off when disabled or without a picture", () => {
    expect(buildMascotAnim({ ...std, enabled: false }, sheet)).toBeNull();
    expect(buildMascotAnim(std, null)).toBeNull();
    expect(mascotAnimProblem({ ...std, enabled: false, idleRow: 99 })).toBeNull();
  });

  it("a loop that does not fit the grid means no animation, never a broken picture", () => {
    expect(buildMascotAnim({ ...std, idleRow: 11 }, sheet)).toBeNull();
    expect(buildMascotAnim({ ...std, idleFrames: 9 }, sheet)).toBeNull();
    expect(buildMascotAnim({ ...std, columns: 4000 }, sheet)).toBeNull();
    expect(buildMascotAnim(std, { width: 4, height: 4 })).toBeNull(); // fewer pixels than cells
  });

  it("a click clip that does not fit is dropped but the loop still plays", () => {
    expect(buildMascotAnim({ ...std, actionRow: 20 }, sheet)).toMatchObject({ idle: { row: 0, frames: 6 }, action: null });
    expect(buildMascotAnim({ ...std, actionEnabled: false }, sheet)?.action).toBeNull();
  });

  it("rejects non-integers", () => {
    expect(mascotAnimProblem({ ...std, fps: 2.5 })).toMatch(/Speed/);
    expect(mascotAnimProblem({ ...std, idleRow: -1 })).toMatch(/Loop row/);
    expect(mascotAnimProblem({ ...std, rows: NaN })).toMatch(/Rows/);
  });
});
