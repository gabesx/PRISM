// Where a sidebar popover goes, from its button's rectangle and the window's size. Pure, so it is tested directly.
type Box = { top: number; bottom: number; left: number; right: number };
type Size = { width: number; height: number };
export type Placement = { top?: number; bottom?: number; left: number; maxHeight: number };

const MARGIN = 16; // kept free on every side of the window
const GAP = 8; // between the button and the panel
const MIN_HEIGHT = 120; // in a window too short for the panel beside its button, it covers the button rather than shrink below this
const clampLeft = (left: number, width: number, win: Size) => Math.max(MARGIN, Math.min(left, win.width - Math.min(width, win.width - 2 * MARGIN) - MARGIN));

/** Below the button, its left or right edge lined up with it. */
export function placeBelow(button: Box, win: Size, width: number, align: "left" | "right"): Placement {
  const top = Math.max(MARGIN, Math.min(button.bottom + GAP, win.height - MARGIN - MIN_HEIGHT));
  return { top, left: clampLeft(align === "left" ? button.left : button.right - width, width, win), maxHeight: win.height - top - MARGIN };
}

/** Above the button (the profile block sits at the bottom of the sidebar). `bottom` is measured from the window's bottom edge. */
export function placeAbove(button: Box, win: Size, width: number): Placement {
  const bottom = Math.max(MARGIN, Math.min(win.height - button.top + GAP, win.height - MARGIN - MIN_HEIGHT));
  return { bottom, left: clampLeft(button.left, width, win), maxHeight: win.height - bottom - MARGIN };
}
