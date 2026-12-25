"use client";

import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Placement } from "./popoverPlacement";
import { useDismiss } from "./useDismiss";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';

/** Is this Tab press about to leave the panel? `active` is where the focus is now; the panel itself counts as its start. */
export function leavesPanel(shift: boolean, active: unknown, panel: unknown, stops: readonly unknown[]): boolean {
  if (shift) return active === panel || active === stops[0] || stops.length === 0;
  return stops.length === 0 || active === stops[stops.length - 1];
}

/**
 * A panel opened by a button in the sidebar (notifications, GitHub account). It is portalled to <body>, so no ancestor's overflow, stacking context or sticky
 * positioning can clip or cover it. The portal also puts it at the end of the tab order, so the focus is moved into it when it opens, and tabbing out of
 * either end closes it and returns to the button: for the keyboard it behaves as if it stood right after its button.
 */
export default function SidebarPopover({ open, onClose, trigger, label, place, className, children }: {
  open: boolean;
  onClose: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
  label: string;
  place: (button: DOMRect, win: { width: number; height: number }) => Placement;
  className: string;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<Placement | null>(null);
  useDismiss({ open, onClose, inside: [trigger, panel], trigger });

  const update = useEffectEvent(() => {
    const r = trigger.current?.getBoundingClientRect();
    if (r) setPos(place(r, { width: window.innerWidth, height: window.innerHeight }));
  });
  useEffect(() => {
    if (!open) return;
    const onMove = () => update();
    onMove();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open]);

  const shown = open && pos !== null;
  useEffect(() => {
    if (shown) panel.current?.focus({ preventScroll: true });
  }, [shown]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Tab") return;
    const stops = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (!leavesPanel(e.shiftKey, document.activeElement, e.currentTarget, stops)) return;
    e.preventDefault();
    onClose();
    trigger.current?.focus();
  }

  if (!shown) return null;
  return createPortal(
    <div ref={panel} role="region" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown} style={pos} className={`fixed z-[2147483000] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white shadow-xl outline-none ${className}`}>
      {children}
    </div>,
    document.body,
  );
}
