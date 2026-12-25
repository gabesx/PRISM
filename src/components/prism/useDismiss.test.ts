import { describe, expect, it, vi } from "vitest";
import { onDismissKey, onOutsidePress } from "./useDismiss";

// A stand-in element: it "contains" the nodes it is given.
const el = (...nodes: object[]) => ({ current: { contains: (n: unknown) => nodes.includes(n as object), focus: vi.fn() } as unknown as HTMLElement });
const inPanel = {} as Element;
const outside = {} as Element;

function setup() {
  const trigger = el();
  return { trigger, onClose: vi.fn(), inside: [el(), el(inPanel)] };
}

describe("onOutsidePress", () => {
  it("closes on a press outside, not on one inside any of the parts", () => {
    const h = setup();
    onOutsidePress({ target: inPanel }, h);
    expect(h.onClose).not.toHaveBeenCalled();
    onOutsidePress({ target: outside }, h);
    expect(h.onClose).toHaveBeenCalledOnce();
  });
});

describe("onDismissKey", () => {
  it("Escape closes and gives the focus back to the button when it was inside the panel", () => {
    const h = setup();
    onDismissKey({ key: "Escape", isComposing: false }, h, inPanel);
    expect(h.onClose).toHaveBeenCalledOnce();
    expect(h.trigger.current!.focus).toHaveBeenCalledOnce();
  });
  it("does not steal the focus when it is somewhere else on the page", () => {
    const h = setup();
    onDismissKey({ key: "Escape", isComposing: false }, h, outside);
    expect(h.onClose).toHaveBeenCalledOnce();
    expect(h.trigger.current!.focus).not.toHaveBeenCalled();
  });
  it("ignores other keys, and Escape while an input method is composing", () => {
    const h = setup();
    onDismissKey({ key: "a", isComposing: false }, h, inPanel);
    onDismissKey({ key: "Escape", isComposing: true }, h, inPanel);
    expect(h.onClose).not.toHaveBeenCalled();
  });
});
