"use client";

import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * A modal dialog over the page, drawn in its own layer. It closes on Escape and on a click outside it, keeps keyboard focus
 * inside while open, stops the page behind it from scrolling, and puts focus back where it was when it closes. `initialFocus`
 * says which control gets focus first (the first one in the dialog by default).
 */
export default function ModalShell({
  labelledBy,
  onClose,
  children,
  widthClass = "max-w-5xl",
  initialFocus,
}: {
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
  widthClass?: string;
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const focusables = () =>
      panel.current ? [...panel.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')] : [];
    (initialFocus?.current ?? focusables()[0])?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      opener?.focus?.();
    };
  }, [initialFocus]);

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && closeRef.current()}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={labelledBy} className={`flex max-h-[85vh] w-full ${widthClass} flex-col overflow-hidden rounded-2xl bg-white shadow-2xl`}>
        {children}
      </div>
    </div>,
    document.body
  );
}
