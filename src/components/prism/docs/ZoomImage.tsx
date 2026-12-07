"use client";

import { Minus, Plus, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// A picture that opens full screen when clicked: zoom with + / - / the wheel, drag to pan, Escape or the close button to leave. The overlay is
// portalled to <body> so neither the document's own zoom nor any clipping ancestor affects it.

const MIN = 0.25;
const MAX = 8;

export default function ZoomImage({ src, alt, style, className }: { src: string; alt: string; style?: React.CSSProperties; className?: string }) {
  const [open, setOpen] = useState(false);
  const [z, setZ] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const reset = () => { setZ(1); setPan({ x: 0, y: 0 }); };
  const zoom = (f: number) => setZ((v) => Math.min(MAX, Math.max(MIN, v * f)));

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      else if (e.key === "+" || e.key === "=") zoom(1.25);
      else if (e.key === "-") zoom(0.8);
      else if (e.key === "0") reset();
    };
    document.addEventListener("keydown", esc);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", esc); document.body.style.overflow = prev; };
  }, [open]);

  const bar = "inline-flex h-8 w-8 items-center justify-center rounded-md text-white hover:bg-white/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-white";
  return (
    <>
      <button type="button" onClick={() => { reset(); setOpen(true); }} aria-label={`Enlarge: ${alt}`} className="block max-w-full cursor-zoom-in rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        {/* eslint-disable-next-line @next/next/no-img-element -- same-origin authenticated or generated image: nothing for the image optimizer to fetch */}
        <img src={src} alt={alt} loading="lazy" style={style} className={className} />
      </button>
      {open && createPortal(
        <div role="dialog" aria-modal="true" aria-label={alt} className="fixed inset-0 z-[2147483000] flex flex-col bg-slate-950/90">
          <div className="flex items-center justify-between gap-2 px-4 py-2 text-white">
            <p className="min-w-0 truncate text-sm">{alt}</p>
            <div className="flex items-center gap-1">
              <button type="button" className={bar} onClick={() => zoom(0.8)} aria-label="Zoom out"><Minus size={16} aria-hidden="true" /></button>
              <output aria-live="polite" className="min-w-12 text-center font-mono text-xs">{Math.round(z * 100)}%</output>
              <button type="button" className={bar} onClick={() => zoom(1.25)} aria-label="Zoom in"><Plus size={16} aria-hidden="true" /></button>
              <button type="button" className={bar} onClick={reset} aria-label="Reset zoom"><RotateCcw size={15} aria-hidden="true" /></button>
              <button type="button" className={bar} onClick={() => setOpen(false)} aria-label="Close" autoFocus><X size={18} aria-hidden="true" /></button>
            </div>
          </div>
          <div
            className="relative min-h-0 flex-1 cursor-grab touch-none select-none overflow-hidden active:cursor-grabbing"
            onWheel={(e) => zoom(e.deltaY < 0 ? 1.1 : 0.9)}
            onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }; e.currentTarget.setPointerCapture(e.pointerId); }}
            onPointerMove={(e) => { if (drag.current) setPan({ x: drag.current.px + e.clientX - drag.current.x, y: drag.current.py + e.clientY - drag.current.y }); }}
            onPointerUp={() => { drag.current = null; }}
            onPointerCancel={() => { drag.current = null; }}
            onDoubleClick={reset}
          >
            <div className="flex h-full w-full items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt={alt} draggable={false} className="max-h-full max-w-full rounded bg-white" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${z})`, transformOrigin: "center" }} />
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
