"use client";

import { useId } from "react";

export function Sparkline({ values, compact = false }: { values: number[]; compact?: boolean }) {
  const gradientId = useId();
  const points = values.length > 0 ? values : [0, 0, 0, 0];
  const forward: number[] = [];
  const backward: number[] = [];
  const alpha = 0.35;
  for (let i = 0; i < points.length; i += 1) {
    const prev = i === 0 ? points[i] : forward[i - 1];
    forward.push(alpha * points[i] + (1 - alpha) * prev);
  }
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const prev = i === points.length - 1 ? points[i] : backward[0];
    backward.unshift(alpha * points[i] + (1 - alpha) * prev);
  }
  const smoothed = points.map((_, i) => (forward[i] + backward[i]) / 2);
  const max = Math.max(1, ...smoothed);
  const min = Math.min(...smoothed);
  const range = Math.max(1, max - min);
  const hasVariance = max !== min;
  const coords = smoothed.map((v, i) => {
    const x = points.length <= 1 ? 0 : (i / (points.length - 1)) * 100;
    const y = hasVariance ? 88 - ((v - min) / range) * 64 : 82;
    return { x, y };
  });
  const linePath = coords
    .map((p, index) => {
      if (index === 0) return `M ${p.x} ${p.y}`;
      const prev = coords[index - 1];
      const cpX = (prev.x + p.x) / 2;
      return `C ${cpX} ${prev.y}, ${cpX} ${p.y}, ${p.x} ${p.y}`;
    })
    .join(" ");
  const areaPath = `${linePath} L 100 96 L 0 96 Z`;

  return (
    <svg
      viewBox="0 0 100 100"
      className={`w-full overflow-visible ${compact ? "h-8" : "h-28"}`}
      preserveAspectRatio="none"
    >
      <path d={areaPath} fill={`url(#${gradientId})`} className="transition-opacity duration-300" />
      <path
        d={linePath}
        fill="none"
        stroke="#2563eb"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2563eb" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
        </linearGradient>
      </defs>
    </svg>
  );
}
