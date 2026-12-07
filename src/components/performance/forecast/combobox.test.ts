import { describe, expect, it } from "vitest";
import { clampActive, comboKey, initialCombo, optionId } from "./combobox";

describe("people picker keyboard", () => {
  it("opens on ArrowDown and moves, wrapping at both ends", () => {
    let r = comboKey(initialCombo, "ArrowDown", 3);
    expect(r.state).toEqual({ open: true, active: 0 });
    expect(r.preventDefault).toBe(true);
    r = comboKey(r.state, "ArrowDown", 3); expect(r.state.active).toBe(1);
    r = comboKey({ open: true, active: 2 }, "ArrowDown", 3); expect(r.state.active).toBe(0);
    r = comboKey({ open: true, active: 0 }, "ArrowUp", 3); expect(r.state.active).toBe(2);
    expect(comboKey(initialCombo, "ArrowUp", 3).state).toEqual({ open: true, active: 2 });
  });
  it("Enter chooses the active option, and swallows Enter on an open list with nothing active", () => {
    expect(comboKey({ open: true, active: 1 }, "Enter", 3)).toEqual({ state: { open: false, active: -1 }, select: 1, preventDefault: true });
    expect(comboKey({ open: true, active: -1 }, "Enter", 3)).toMatchObject({ select: null, preventDefault: true });
    expect(comboKey(initialCombo, "Enter", 3)).toMatchObject({ select: null, preventDefault: false });
  });
  it("Escape closes; Home and End jump", () => {
    expect(comboKey({ open: true, active: 1 }, "Escape", 3).state).toEqual({ open: false, active: -1 });
    expect(comboKey({ open: true, active: 1 }, "End", 3).state.active).toBe(2);
    expect(comboKey({ open: true, active: 2 }, "Home", 3).state.active).toBe(0);
  });
  it("handles an empty list without a highlight", () => {
    expect(comboKey({ open: true, active: -1 }, "ArrowDown", 0).state.active).toBe(-1);
    expect(comboKey({ open: true, active: -1 }, "Enter", 0).select).toBeNull();
    expect(clampActive({ open: true, active: 5 }, 2)).toEqual({ open: true, active: 0 });
    expect(clampActive({ open: true, active: 1 }, 2).active).toBe(1);
  });
  it("names options by list id and index", () => { expect(optionId("l", 2)).toBe("l-opt-2"); });
});
