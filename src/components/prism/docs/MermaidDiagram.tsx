"use client";

import { useEffect, useId, useState } from "react";

// A Mermaid block shown as a picture. The diagram text comes from a (possibly private) repository, so it is treated as untrusted: Mermaid runs in
// its strictest mode (no click handlers, no HTML labels), and the SVG it returns is shown through an <img> data URL, where scripts never run.
// The source stays one click away, and a diagram that does not parse falls back to the plain code with a note.

type Shot = { src: string; width: number } | { error: string };
let queue: Promise<unknown> = Promise.resolve(); // Mermaid renders through shared temporary elements: one at a time

async function draw(id: string, source: string): Promise<Shot> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral", htmlLabels: false, flowchart: { htmlLabels: false }, fontFamily: "Helvetica, Arial, sans-serif" });
  try {
    const { svg } = await mermaid.render(id, source);
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = doc.documentElement;
    const vb = (root.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
    const width = vb.length === 4 && vb[2] > 0 ? Math.round(vb[2]) : 600;
    if (vb.length === 4) {
      root.setAttribute("width", String(width));
      root.setAttribute("height", String(Math.round(vb[3])));
    }
    return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`, width };
  } catch (e) {
    document.getElementById(`d${id}`)?.remove(); // Mermaid leaves its error element behind
    return { error: e instanceof Error ? e.message.split("\n")[0].slice(0, 200) : "The diagram could not be drawn." };
  }
}

export default function MermaidDiagram({ source }: { source: string }) {
  const id = `m${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [shot, setShot] = useState<Shot | null>(null);

  useEffect(() => {
    let live = true;
    const job = queue.then(() => draw(id, source));
    queue = job.catch(() => undefined);
    void job.then((s) => live && setShot(s)).catch(() => live && setShot({ error: "The diagram could not be drawn." }));
    return () => {
      live = false;
    };
  }, [id, source]);

  return (
    <figure className="my-4 space-y-2">
      {!shot ? (
        <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-6 text-center text-xs text-slate-500">Drawing diagram…</p>
      ) : "error" in shot ? (
        <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">This diagram could not be drawn ({shot.error}). Its source is shown below.</p>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- a generated data URL: nothing for the image optimizer to fetch
        <img src={shot.src} alt="Diagram" style={{ width: shot.width, maxWidth: "100%", height: "auto" }} className="rounded-lg border border-slate-200 bg-white p-2" />
      )}
      <details open={Boolean(shot && "error" in shot)} className="text-xs text-slate-500">
        <summary className="cursor-pointer">Show source</summary>
        <pre className="mt-2 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[0.85em] text-slate-800">{source}</pre>
      </details>
    </figure>
  );
}
