"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { recall, remember, useKept } from "./readerMemory";
import { ExternalLink, Link2, Check, Maximize2, Minimize2, Minus, PanelLeft, PanelRight, Plus, RotateCcw } from "lucide-react";

// The reading workspace: a file browser (left), the document (centre) and "On this page" (right). The left and right panes can be hidden, the
// document can be zoomed (only the document, never the page or the browser's own zoom) and widened. Everything the server decided (which files
// exist, which document is open) arrives as props; nothing here reads from GitHub. Outline and scroll-spy are built from the rendered headings.

const STEP = 10;
const MIN = 60;
const MAX = 200;
const PANE_MIN = 200;
const PANE_MAX = 560;
const clampW = (w: number) => Math.min(PANE_MAX, Math.max(PANE_MIN, Math.round(w)));

/** A drag handle between panes: drag, arrow keys to nudge, double-click to reset. `side` is the edge of the pane it sits on; the width persists. */
function PaneResizer({ side, width, onChange, label }: { side: "right" | "left"; width: number; onChange: (w: number) => void; label: string }) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  const end = () => { drag.current = null; document.body.classList.remove("col-resizing"); };
  return (
    <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuemin={PANE_MIN} aria-valuemax={PANE_MAX} aria-valuenow={width} tabIndex={0}
      onPointerDown={(e) => { drag.current = { x: e.clientX, w: width }; e.currentTarget.setPointerCapture(e.pointerId); document.body.classList.add("col-resizing"); }}
      onPointerMove={(e) => { if (drag.current) onChange(clampW(drag.current.w + (e.clientX - drag.current.x) * (side === "right" ? 1 : -1))); }}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onChange(0)}
      onKeyDown={(e) => {
        const d = e.key === "ArrowRight" ? 16 : e.key === "ArrowLeft" ? -16 : 0;
        if (!d) return;
        e.preventDefault();
        onChange(clampW(width + d * (side === "right" ? 1 : -1)));
      }}
      className={`group absolute inset-y-0 ${side === "right" ? "-right-1.5" : "-left-1.5"} z-30 hidden w-3 cursor-col-resize touch-none select-none focus:outline-none lg:block`}>
      <span className="mx-auto block h-full w-px bg-transparent transition group-hover:bg-indigo-400 group-focus-visible:bg-indigo-500 group-active:bg-indigo-500" />
    </div>
  );
}

/** Pane width kept in localStorage; 0 means "the default". Read after mount so server and client render the same first. */
function useStoredWidth(key: string): [number, (w: number) => void] {
  const [w, setW] = useState(0);
  useEffect(() => {
    const v = Number(localStorage.getItem(key));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (v) setW(clampW(v));
  }, [key]);
  const set = (n: number) => { setW(n); try { if (n) localStorage.setItem(key, String(n)); else localStorage.removeItem(key); } catch { /* not persisted */ } };
  return [w, set];
}

type Heading = { id: string; text: string; level: number };

export type DocsWorkspaceProps = {
  files: ReactNode;
  account: ReactNode;
  crumbs: { repo: string; segments: string[]; branch: string | null } | null;
  hasDoc: boolean;
  /** The open file on github.com, or null. */
  githubUrl?: string | null;
  /** Names the open document (repository, branch, path), to come back to where it was scrolled to. */
  docKey?: string | null;
  /** More controls for the open document. */
  actions?: ReactNode;
  children: ReactNode;
};

const iconBtn = "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";

export default function DocsWorkspace({ files, account, crumbs, hasDoc, githubUrl = null, docKey = null, actions, children }: DocsWorkspaceProps) {
  // Kept from document to document, like the scroll position of each document.
  const [left, setLeft] = useKept("pane:files", true);
  const [right, setRight] = useKept("pane:outline", true);
  const [wide, setWide] = useKept("wide", false);
  const [zoom, setZoom] = useKept("zoom", 100);
  const [copied, setCopied] = useState(false);
  const [outline, setOutline] = useState<Heading[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [leftW, setLeftW] = useStoredWidth("prism.docs.filesWidth");
  const [rightW, setRightW] = useStoredWidth("prism.docs.outlineWidth");
  const pane = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const hs = [...(body.current?.querySelectorAll("h1[id], h2[id], h3[id]") ?? [])];
    setOutline(hs.map((h) => ({ id: h.id, level: Number(h.tagName[1]), text: (h.textContent ?? "").replace(/#$/, "").trim() })));
    setActive(hs[0]?.id ?? null);
  }, [children]);

  // Back at a document read before: where it was left, unless the address names a heading.
  useLayoutEffect(() => {
    const at = docKey ? recall<number>(`scroll:${docKey}`) : undefined;
    if (pane.current && at !== undefined && !window.location.hash) pane.current.scrollTop = at;
  }, [docKey]);

  // A place named in HTML (<a name="x">) has a prefixed id (htmlSubset.ts), which the browser does not find for "#x".
  useEffect(() => {
    const jump = () => {
      let id = window.location.hash.slice(1);
      try { id = decodeURIComponent(id); } catch { /* as it is */ }
      if (id && !document.getElementById(id)) document.getElementById(`user-content-${id}`)?.scrollIntoView();
    };
    jump();
    window.addEventListener("hashchange", jump);
    return () => window.removeEventListener("hashchange", jump);
  }, [docKey]);

  const spy = useCallback(() => {
    const p = pane.current;
    if (!p) return;
    if (docKey) remember(`scroll:${docKey}`, p.scrollTop);
    const top = p.getBoundingClientRect().top;
    let cur: string | null = null;
    for (const h of body.current?.querySelectorAll("h1[id], h2[id], h3[id]") ?? []) { if (h.getBoundingClientRect().top - top <= 96) cur = h.id; else break; }
    if (cur) setActive(cur);
  }, [docKey]);

  const go = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
    el.classList.remove("doc-flash");
    void el.offsetWidth;
    el.classList.add("doc-flash");
    setActive(id);
    try { history.replaceState(null, "", `#${encodeURIComponent(id)}`); } catch { /* the address bar is a nicety */ }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(window.location.href); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* clipboard blocked: nothing to do */ }
  };

  const min = Math.min(...outline.map((h) => h.level), 3);
  return (
    <div className="flex min-h-[28rem] flex-col overflow-hidden border-t border-slate-200 bg-white lg:h-screen">
      <style>{`@keyframes doc-flash{0%{background:rgba(99,102,241,.22)}100%{background:transparent}}.doc-flash{animation:doc-flash 1.6s ease-out;border-radius:6px}@media (prefers-reduced-motion:reduce){.doc-flash{animation:none}}`}</style>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-base font-semibold tracking-tight text-slate-900">GitHub Docs</h1>
          <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[0.6875rem] font-medium text-slate-600">Read-only</span>
        </div>
        <div className="flex items-center gap-2">
          <div role="group" aria-label="Panes" className="flex items-center gap-1 rounded-lg border border-slate-200/80 bg-slate-100/80 p-1">
            <button type="button" onClick={() => setLeft(!left)} aria-pressed={left} className={`${iconBtn} ${left ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-900"}`}><PanelLeft size={15} aria-hidden="true" /><span className="hidden md:inline">Files</span></button>
            <button type="button" onClick={() => setRight(!right)} aria-pressed={right} className={`${iconBtn} ${right ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-900"}`}><PanelRight size={15} aria-hidden="true" /><span className="hidden md:inline">Outline</span></button>
          </div>
          {account}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {left && (
          <aside aria-label="Repository browser" style={leftW ? ({ "--pane-w": `${leftW}px` } as React.CSSProperties) : undefined} className={`relative flex max-h-72 shrink-0 flex-col border-b border-slate-200 bg-slate-50 lg:max-h-none lg:border-b-0 lg:border-r ${leftW ? "lg:w-[var(--pane-w)]" : "lg:w-72 xl:w-80"}`}>
            {files}
            <PaneResizer side="right" width={leftW || 288} onChange={setLeftW} label="Resize the file browser" />
          </aside>
        )}

        <section aria-label="Document reader" className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
            <nav aria-label="Document path" className="flex min-w-0 items-center gap-1.5 overflow-hidden font-mono text-xs text-slate-500">
              {crumbs ? (
                <>
                  <span className="shrink-0 font-semibold text-slate-800">{crumbs.repo}</span>
                  {crumbs.segments.map((s, i) => (
                    <span key={i} className="flex min-w-0 items-center gap-1.5"><span aria-hidden="true" className="text-slate-300">/</span><span className={i === crumbs.segments.length - 1 ? "truncate font-semibold text-indigo-700" : "truncate"}>{s}</span></span>
                  ))}
                  {crumbs.branch && <span className="hidden shrink-0 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[0.625rem] text-slate-600 sm:inline">{crumbs.branch}</span>}
                </>
              ) : <span className="font-sans italic text-slate-500">No repository selected</span>}
            </nav>
            {hasDoc && (
              <div className="flex shrink-0 items-center gap-2">
                {actions}
                <button type="button" onClick={copy} className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${copied ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900"}`}>
                  {copied ? <Check size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
                  <span className="hidden sm:inline">{copied ? "Copied" : "Copy deep link"}</span>
                </button>
                {githubUrl && (
                  <a href={githubUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
                    <ExternalLink size={14} aria-hidden="true" /><span className="hidden sm:inline">Open on GitHub</span>
                  </a>
                )}
                <div role="group" aria-label="Zoom" className="inline-flex items-center overflow-hidden rounded-lg border border-slate-200 bg-white">
                  <button type="button" onClick={() => setZoom(Math.max(MIN, zoom - STEP))} disabled={zoom <= MIN} aria-label="Zoom out" title="Zoom out" className="px-2 py-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500"><Minus size={14} aria-hidden="true" /></button>
                  <output aria-live="polite" aria-label="Zoom level" className="min-w-[3.5rem] border-x border-slate-200 bg-slate-50/70 px-2 py-1 text-center font-mono text-[0.6875rem] font-medium text-slate-700">{zoom}%</output>
                  <button type="button" onClick={() => setZoom(Math.min(MAX, zoom + STEP))} disabled={zoom >= MAX} aria-label="Zoom in" title="Zoom in" className="px-2 py-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500"><Plus size={14} aria-hidden="true" /></button>
                  <button type="button" onClick={() => setZoom(100)} disabled={zoom === 100} title="Reset zoom" className="inline-flex items-center gap-1 border-l border-slate-200 px-2.5 py-1.5 text-[0.6875rem] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500"><RotateCcw size={12} aria-hidden="true" />Reset</button>
                </div>
                <button type="button" onClick={() => setWide(!wide)} aria-pressed={wide} aria-label={wide ? "Collapse to centred width" : "Expand to full width"} title={wide ? "Collapse to centred width" : "Expand to full width"} className={`inline-flex items-center rounded-lg border p-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${wide ? "border-indigo-200 bg-indigo-50 text-indigo-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
                  {wide ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
                </button>
              </div>
            )}
          </div>
          <div ref={pane} onScroll={spy} tabIndex={0} role="region" aria-label="Document content" className="min-h-[16rem] flex-1 overflow-y-auto px-5 py-7 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 sm:px-10">
            <div ref={body} className={`mx-auto w-full pb-24 transition-[max-width] duration-200 ${wide ? "max-w-full" : "max-w-[780px]"}`} style={{ zoom: zoom / 100 }}>{children}</div>
          </div>
        </section>

        {right && (
          <aside aria-label="Document outline" style={rightW ? ({ "--pane-w": `${rightW}px` } as React.CSSProperties) : undefined} className={`relative hidden shrink-0 flex-col border-l border-slate-200 bg-slate-50/50 lg:flex ${rightW ? "lg:w-[var(--pane-w)]" : "lg:w-60 xl:w-64"}`}>
            <PaneResizer side="left" width={rightW || 240} onChange={setRightW} label="Resize the outline" />
            <p className="border-b border-slate-200/80 px-4 py-3 text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-500">On this page</p>
            <nav aria-label="On this page" className="flex-1 space-y-1 overflow-y-auto p-3">
              {outline.length === 0 ? <p className="px-2 py-4 text-center text-xs italic text-slate-500">{hasDoc ? "No headings in this document." : "Open a document to see its headings."}</p> : outline.map((h, i) => (
                <button key={`${h.id}-${i}`} type="button" onClick={() => go(h.id)} aria-current={active === h.id ? "location" : undefined} style={{ paddingLeft: `${8 + (h.level - min) * 12}px` }} className={`block w-full truncate rounded-lg py-1.5 pr-2 text-left text-xs transition hover:bg-slate-200/50 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${active === h.id ? "bg-indigo-50 font-semibold text-indigo-700" : h.level === min ? "font-semibold text-slate-800" : "text-slate-600"}`} title={h.text}>{h.text}</button>
              ))}
            </nav>
          </aside>
        )}
      </div>
    </div>
  );
}
