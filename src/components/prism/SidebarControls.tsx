"use client";

import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useRef, useState } from "react";

// The sidebar's size lives on <html>, where the script in app/layout.tsx puts it before paint: `--sb-w` (the width the person chose) and
// `data-sb="collapsed"` (icons only). CSS reads both (globals.css), so nothing here renders differently on server and browser.
const KEY = "prism-sidebar";
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 260;
const clamp = (n: number) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(n)));

const root = () => document.documentElement;
const currentWidth = () => clamp(parseFloat(root().style.getPropertyValue("--sb-w")) || SIDEBAR_DEFAULT);
const isCollapsed = () => root().dataset.sb === "collapsed";
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ w: currentWidth(), c: isCollapsed() }));
  } catch {
    /* storage blocked: the choice lasts until reload */
  }
}
function setWidth(px: number) {
  root().style.setProperty("--sb-w", `${clamp(px)}px`);
}

/** Collapse/expand button. The icon follows the `data-sb` attribute through CSS. */
export function SidebarToggle() {
  return (
    <button type="button" onClick={() => { if (isCollapsed()) delete root().dataset.sb; else root().dataset.sb = "collapsed"; save(); }}
      aria-label="Collapse or expand the sidebar" title="Collapse or expand the sidebar"
      className="hidden h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 lg:inline-flex">
      <PanelLeftClose size={18} aria-hidden="true" className="sb-collapsed:hidden" />
      <PanelLeftOpen size={18} aria-hidden="true" className="hidden sb-collapsed:block" />
    </button>
  );
}

/** The drag handle on the sidebar's right edge: drag to resize, arrow keys to nudge, double-click to reset. Hidden while collapsed and on small screens. */
export function SidebarResizer() {
  const [now, setNow] = useState(SIDEBAR_DEFAULT); // for assistive technology only; the layout reads the CSS variable
  const drag = useRef<{ x: number; w: number } | null>(null);
  const apply = (px: number) => { setWidth(px); setNow(currentWidth()); };
  return (
    <div role="separator" aria-orientation="vertical" aria-label="Resize the sidebar" aria-valuemin={SIDEBAR_MIN} aria-valuemax={SIDEBAR_MAX} aria-valuenow={now} tabIndex={0}
      onFocus={() => setNow(currentWidth())}
      onPointerDown={(e) => { drag.current = { x: e.clientX, w: currentWidth() }; e.currentTarget.setPointerCapture(e.pointerId); document.body.classList.add("col-resizing"); }}
      onPointerMove={(e) => { if (drag.current) apply(drag.current.w + e.clientX - drag.current.x); }}
      onPointerUp={() => { if (!drag.current) return; drag.current = null; document.body.classList.remove("col-resizing"); save(); }}
      onPointerCancel={() => { drag.current = null; document.body.classList.remove("col-resizing"); save(); }}
      onDoubleClick={() => { apply(SIDEBAR_DEFAULT); save(); }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 48 : 16;
        if (e.key === "ArrowLeft") apply(currentWidth() - step);
        else if (e.key === "ArrowRight") apply(currentWidth() + step);
        else if (e.key === "Home") apply(SIDEBAR_MIN);
        else if (e.key === "End") apply(SIDEBAR_MAX);
        else return;
        e.preventDefault();
        save();
      }}
      className="group absolute inset-y-0 -right-1.5 z-30 hidden w-3 cursor-col-resize touch-none select-none focus:outline-none lg:block sb-collapsed:hidden">
      <span aria-hidden="true" className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-transparent transition-colors group-hover:bg-indigo-500/70 group-focus-visible:bg-indigo-500 group-active:w-0.5 group-active:bg-indigo-500" />
    </div>
  );
}
