import { describe, expect, it } from "vitest";
import { isImeComposing } from "./imeKey";

describe("isImeComposing", () => {
  it("is true while the IME composes (standard order of events)", () => {
    expect(isImeComposing({ isComposing: true, keyCode: 13 })).toBe(true);
  });
  it("is true for Safari's confirming Enter that arrives after compositionend (keyCode 229)", () => {
    expect(isImeComposing({ isComposing: false, keyCode: 229 })).toBe(true);
  });
  it("is false for an ordinary Enter", () => {
    expect(isImeComposing({ isComposing: false, keyCode: 13 })).toBe(false);
  });
});
