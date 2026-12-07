"use client";

import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ScheduleTaskLink } from "@/lib/performance/workloadSchedule";

type RegisterBar = (issueKey: string, node: HTMLDivElement | null) => void;

const GanttLinksContext = createContext<RegisterBar | null>(null);

/** Read inside a task-bar-rendering component; returns null when not wrapped
 * in a GanttLinksProvider (call sites for aggregate person/epic/group rows
 * never wrap this, so their bars simply never register — links are
 * issue-to-issue only). */
export function useGanttBarRegister(): RegisterBar | null {
  return useContext(GanttLinksContext);
}

type LinkStyle = { color: string; dash?: string; marker: "arrow" | "diamond" | "none" };

const LINK_STYLES: Record<string, LinkStyle> = {
  blocks: { color: "#ef4444", marker: "arrow" },
  relates: { color: "#94a3b8", dash: "4 3", marker: "none" },
  duplicate: { color: "#f97316", dash: "6 2 1 2", marker: "arrow" },
  cloners: { color: "#8b5cf6", dash: "1 3", marker: "arrow" },
  clone: { color: "#8b5cf6", dash: "1 3", marker: "arrow" },
  test: { color: "#14b8a6", marker: "diamond" },
  tests: { color: "#14b8a6", marker: "diamond" },
};
const DEFAULT_LINK_STYLE: LinkStyle = { color: "#cbd5e1", dash: "4 3", marker: "none" };

function styleFor(type: string): LinkStyle {
  return LINK_STYLES[type.trim().toLowerCase()] ?? DEFAULT_LINK_STYLE;
}

/** Marker fill can't vary per-line via CSS alone with broad browser support
 * (`context-stroke` is too new to rely on), so each distinct (kind, color)
 * pair used across `LINK_STYLES` gets its own pre-colored <marker>. */
function markerKey(style: LinkStyle): string | null {
  return style.marker === "none" ? null : `${style.marker}-${style.color.replace("#", "")}`;
}

const MARKER_SPECS = (() => {
  const seen = new Map<string, LinkStyle>();
  for (const style of Object.values(LINK_STYLES)) {
    const key = markerKey(style);
    if (key && !seen.has(key)) seen.set(key, style);
  }
  return [...seen.entries()];
})();

type Edge = { x1: number; y1: number; x2: number; y2: number; style: LinkStyle };
type Stub = { x: number; y: number; pointRight: boolean; style: LinkStyle };
type Geometry = { edges: Edge[]; stubs: Stub[]; width: number; height: number };

const EMPTY_GEOMETRY: Geometry = { edges: [], stubs: [], width: 0, height: 0 };
const STUB_LENGTH = 14;

export function GanttLinksProvider({
  enabled,
  linksByIssueKey,
  expanded,
  children,
}: {
  enabled: boolean;
  linksByIssueKey: Map<string, ScheduleTaskLink[]>;
  expanded: Set<string>;
  children: ReactNode;
}) {
  const idPrefix = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const barsRef = useRef(new Map<string, HTMLDivElement>());
  const [geometry, setGeometry] = useState<Geometry>(EMPTY_GEOMETRY);

  const registerBar = useMemo<RegisterBar>(
    () => (issueKey, node) => {
      if (node) barsRef.current.set(issueKey, node);
      else barsRef.current.delete(issueKey);
    },
    []
  );

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) {
      setGeometry(EMPTY_GEOMETRY);
      return;
    }

    const measure = () => {
      const containerRect = container.getBoundingClientRect();
      const scrollLeft = container.scrollLeft;
      const scrollTop = container.scrollTop;
      const toContentRect = (node: HTMLElement) => {
        const r = node.getBoundingClientRect();
        return {
          left: r.left - containerRect.left + scrollLeft,
          top: r.top - containerRect.top + scrollTop,
          width: r.width,
          height: r.height,
        };
      };

      const drawn = new Set<string>();
      const edges: Edge[] = [];
      const stubs: Stub[] = [];

      for (const [issueKey, node] of barsRef.current) {
        const links = linksByIssueKey.get(issueKey);
        if (!links || links.length === 0) continue;
        const cr = toContentRect(node);
        const cy = cr.top + cr.height / 2;

        for (const link of links) {
          const pairKey = [issueKey, link.key].sort().join("|") + `|${link.type}`;
          if (drawn.has(pairKey)) continue;

          const counterpartNode = barsRef.current.get(link.key);
          const style = styleFor(link.type);
          if (!counterpartNode) {
            // Counterpart is off-screen (collapsed group, a different
            // status/updated card, or an unscheduled task) — a stub beats
            // silently dropping the relation.
            stubs.push({
              x: link.direction === "outward" ? cr.left + cr.width : cr.left,
              y: cy,
              pointRight: link.direction === "outward",
              style,
            });
            continue;
          }

          drawn.add(pairKey);
          const pr = toContentRect(counterpartNode);
          const py = pr.top + pr.height / 2;
          // `link.direction` is relative to *this* bar — "outward" means this
          // bar is the blocker/source, so the arrow points from here to the
          // counterpart; "inward" means the reverse. Correct regardless of
          // which of the pair's two bars gets iterated first.
          const [sx, sy, tx, ty] =
            link.direction === "outward"
              ? [cr.left + cr.width, cy, pr.left, py]
              : [pr.left + pr.width, py, cr.left, cy];
          edges.push({ x1: sx, y1: sy, x2: tx, y2: ty, style });
        }
      }

      setGeometry({ edges, stubs, width: container.scrollWidth, height: container.scrollHeight });
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => ro.disconnect();
    // `expanded` is intentionally in the deps below though unused in the body:
    // it changing means rows mounted/unmounted (bars registered or dropped)
    // without the container's own box size changing, which the
    // ResizeObserver above wouldn't otherwise catch.
  }, [enabled, linksByIssueKey, expanded]);

  return (
    <GanttLinksContext.Provider value={registerBar}>
      <div ref={containerRef} className="relative overflow-auto">
        {children}
        {enabled && (geometry.edges.length > 0 || geometry.stubs.length > 0) ? (
          <svg
            className="pointer-events-none absolute left-0 top-0"
            width={geometry.width}
            height={geometry.height}
          >
            <defs>
              {MARKER_SPECS.map(([key, style]) =>
                style.marker === "diamond" ? (
                  <marker
                    key={key}
                    id={`${idPrefix}-${key}`}
                    viewBox="0 0 8 8"
                    refX="4"
                    refY="4"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M4,0 L8,4 L4,8 L0,4 z" fill={style.color} />
                  </marker>
                ) : (
                  <marker
                    key={key}
                    id={`${idPrefix}-${key}`}
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M0,0 L8,4 L0,8 z" fill={style.color} />
                  </marker>
                )
              )}
            </defs>
            {geometry.edges.map((e, i) => {
              const key = markerKey(e.style);
              return (
                <line
                  key={`edge-${i}`}
                  x1={e.x1}
                  y1={e.y1}
                  x2={e.x2}
                  y2={e.y2}
                  stroke={e.style.color}
                  strokeWidth={1.5}
                  strokeDasharray={e.style.dash}
                  markerEnd={key ? `url(#${idPrefix}-${key})` : undefined}
                />
              );
            })}
            {geometry.stubs.map((s, i) => {
              const key = markerKey(s.style);
              return (
                <line
                  key={`stub-${i}`}
                  x1={s.x}
                  y1={s.y}
                  x2={s.pointRight ? s.x + STUB_LENGTH : s.x - STUB_LENGTH}
                  y2={s.y}
                  stroke={s.style.color}
                  strokeWidth={1.5}
                  strokeDasharray={s.style.dash}
                  markerEnd={key ? `url(#${idPrefix}-${key})` : undefined}
                />
              );
            })}
          </svg>
        ) : null}
      </div>
    </GanttLinksContext.Provider>
  );
}

const LINKS_LEGEND: { label: string; style: LinkStyle }[] = [
  { label: "Blocks", style: LINK_STYLES.blocks },
  { label: "Relates", style: LINK_STYLES.relates },
  { label: "Duplicate", style: LINK_STYLES.duplicate },
  { label: "Clones", style: LINK_STYLES.cloners },
  { label: "Tests", style: LINK_STYLES.test },
];

export function GanttLinksLegend() {
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[11px] text-slate-500">
      {LINKS_LEGEND.map(({ label, style }) => (
        <span key={label} className="inline-flex items-center gap-1.5">
          <svg width="20" height="8" className="shrink-0">
            <line
              x1={1}
              y1={4}
              x2={19}
              y2={4}
              stroke={style.color}
              strokeWidth={1.5}
              strokeDasharray={style.dash}
            />
          </svg>
          {label}
        </span>
      ))}
    </div>
  );
}
