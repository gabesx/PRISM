"use client";

import { useEffect, useRef, useState } from "react";

// A KPI ticker is feedback, not a feature — 450ms was long enough that the
// number was still moving when the next filter landed.
const DURATION_MS = 250;

export function AnimatedNumber({
  value,
  className = "",
  decimals = 0,
}: {
  value: number;
  className?: string;
  decimals?: number;
}) {
  const [display, setDisplay] = useState(value);
  // Mirrors what is actually on screen. The tween starts here rather than from
  // the previous *target*, so a filter change mid-count continues from the
  // number the user can see instead of snapping back to a stale start.
  const displayRef = useRef(value);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    const to = value;
    const from = displayRef.current;
    if (from === to) return;

    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();

    function settle() {
      displayRef.current = to;
      setDisplay(to);
      frame.current = null;
    }

    // Snap in one frame — the old code fed duration 0 through the same easing
    // math, so `(now - start) / 0` rendered a NaN frame first. All setState
    // still happens inside a rAF callback, never synchronously in the effect.
    if (reduceMotion) {
      frame.current = requestAnimationFrame(settle);
      return () => {
        if (frame.current !== null) {
          cancelAnimationFrame(frame.current);
          frame.current = null;
        }
      };
    }

    function tick(now: number) {
      const t = Math.min(1, (now - start) / DURATION_MS);
      const eased = 1 - (1 - t) ** 3;
      const current = from + (to - from) * eased;
      displayRef.current = current;
      setDisplay(current);
      if (t < 1) {
        frame.current = requestAnimationFrame(tick);
      } else {
        settle();
      }
    }
    frame.current = requestAnimationFrame(tick);

    // Without this, a fast filter change leaves the previous loop running and
    // two rAF chains fight over setDisplay — the visible flicker on rapid
    // filtering.
    return () => {
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
    };
  }, [value]);

  const formatted =
    decimals > 0 ? display.toFixed(decimals) : String(Math.round(display));

  return (
    <span className={`tabular-nums transition-opacity ${className}`}>{formatted}</span>
  );
}
