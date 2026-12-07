"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type MenuPosition = { right: number; top?: number; bottom?: number };

/**
 * A menu that floats over the page instead of sitting inside the element that opened it. A menu inside a scrolling table is cropped
 * by the table and covered by sticky cells, so this one is drawn in its own layer (use `createPortal` to document.body, with
 * `position: fixed` and the returned `pos`). Returns [state, ref for the button, ref for the panel]. It opens below its button, or above it when there is not enough room below, and
 * closes on a click elsewhere, on Escape (returning focus to the button), and when the page scrolls or resizes.
 */
export function useFloatingMenu(estimatedHeight = 200) {
  const [pos, setPos] = useState<MenuPosition | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setPos(null), []);

  const toggle = () =>
    setPos((current) => {
      if (current || !buttonRef.current) return null;
      const r = buttonRef.current.getBoundingClientRect();
      const below = window.innerHeight - r.bottom;
      const flip = below < estimatedHeight + 12 && r.top > below;
      const right = Math.max(8, window.innerWidth - r.right);
      return flip ? { right, bottom: window.innerHeight - r.top + 4 } : { right, top: r.bottom + 4 };
    });

  useEffect(() => {
    if (!pos) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!buttonRef.current?.contains(target) && !panelRef.current?.contains(target)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [pos, close]);

  return [{ open: pos !== null, pos, toggle, close }, buttonRef, panelRef] as const;
}
