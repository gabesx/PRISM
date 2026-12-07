import { Download, ExternalLink } from "lucide-react";
import { parseCsv } from "@/lib/prism/docs/csv";
import CopyButton from "./CopyButton";
import ZoomImage from "./ZoomImage";

// How the non-Markdown file kinds are shown (server components; everything is plain text or a same-origin picture):
//   JSON  a folded tree (native <details>), with the pretty-printed text one click away
//   CSV   a table of the first rows
//   PNG / JPG / SVG ...  the picture, click to enlarge
//   PDF   a card that opens it in the browser's own PDF viewer (a new tab)

const MAX_CHILDREN = 200; // per object or array
const MAX_DEPTH = 14;
const MAX_JSON_BYTES = 1_000_000;

function Scalar({ v }: { v: unknown }) {
  if (v === null) return <span className="text-slate-500">null</span>;
  if (typeof v === "string") return <span className="break-all text-emerald-700">&quot;{v.length > 300 ? `${v.slice(0, 300)}…` : v}&quot;</span>;
  if (typeof v === "number") return <span className="text-sky-700">{String(v)}</span>;
  return <span className="text-violet-700">{String(v)}</span>;
}

function Node({ name, value, depth }: { name: string | null; value: unknown; depth: number }) {
  const label = name === null ? null : <span className="text-slate-800">{name}: </span>;
  if (value === null || typeof value !== "object") return <li className="py-0.5 pl-4">{label}<Scalar v={value} /></li>;
  const entries: [string, unknown][] = Array.isArray(value) ? value.map((v, i) => [String(i), v]) : Object.entries(value as Record<string, unknown>);
  const open = depth < 1;
  const [l, r] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
  return (
    <li>
      <details open={open} className="group/json">
        <summary className="cursor-pointer list-none rounded py-0.5 hover:bg-slate-100 [&::-webkit-details-marker]:hidden">
          <span aria-hidden="true" className="mr-1 inline-block w-3 text-slate-400 transition-transform group-open/json:rotate-90">▸</span>
          {label}<span className="text-slate-500">{l}{entries.length === 0 ? r : <span className="group-open/json:hidden"> {entries.length} {Array.isArray(value) ? "items" : "keys"} {r}</span>}</span>
        </summary>
        <ul className="ml-3 border-l border-slate-200 pl-2">
          {depth >= MAX_DEPTH ? <li className="py-0.5 pl-4 text-slate-500">… (nested too deep to show)</li> : entries.slice(0, MAX_CHILDREN).map(([k, v]) => <Node key={k} name={Array.isArray(value) ? `[${k}]` : k} value={v} depth={depth + 1} />)}
          {depth < MAX_DEPTH && entries.length > MAX_CHILDREN && <li className="py-0.5 pl-4 text-slate-500">… {entries.length - MAX_CHILDREN} more</li>}
        </ul>
        {entries.length > 0 && <span className="text-slate-500">{r}</span>}
      </details>
    </li>
  );
}

export function JsonView({ text }: { text: string }) {
  let parsed: unknown;
  let ok = text.length <= MAX_JSON_BYTES;
  try { if (ok) parsed = JSON.parse(text); } catch { ok = false; }
  if (!ok) return <><p role="status" className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">This is not valid JSON (or it is too large to fold), so it is shown as text.</p><TextBlock text={text} /></>;
  const pretty = JSON.stringify(parsed, null, 2);
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white p-3 font-mono text-[0.8125rem] leading-6"><ul><Node name={null} value={parsed} depth={0} /></ul></div>
      <details className="text-xs text-slate-500"><summary className="cursor-pointer">Show pretty-printed text</summary><div className="mt-2"><TextBlock text={pretty} /></div></details>
    </div>
  );
}

export function TextBlock({ text }: { text: string }) {
  return (
    <div className="group/code relative">
      <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[0.85em]">{text}</pre>
      <CopyButton text={text} />
    </div>
  );
}

export function CsvView({ text, tab }: { text: string; tab: boolean }) {
  const { rows, truncated } = parseCsv(text, tab ? "\t" : ",");
  if (rows.length === 0) return <p className="text-sm text-slate-500">This file is empty.</p>;
  const [head, ...body] = rows;
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="min-w-full border-collapse text-[0.9em]">
          <thead className="bg-slate-50"><tr>{head.map((h, i) => <th key={i} className="border-b border-slate-200 px-3 py-1.5 text-left font-semibold">{h}</th>)}</tr></thead>
          <tbody>{body.map((r, i) => <tr key={i} className={i % 2 ? "bg-slate-50/60" : ""}>{r.map((c, j) => <td key={j} className="border-b border-slate-100 px-3 py-1.5 align-top">{c}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">{body.length} row{body.length === 1 ? "" : "s"}{truncated ? " shown. The file is larger; open it on GitHub for the rest." : ""}</p>
    </div>
  );
}

export function ImageView({ src, name }: { src: string; name: string }) {
  return <div className="rounded-lg border border-slate-200 bg-[repeating-conic-gradient(#f1f5f9_0%_25%,#fff_0%_50%)] bg-[length:16px_16px] p-3"><ZoomImage src={src} alt={name} className="mx-auto h-auto max-h-[70vh] max-w-full" /></div>;
}

export function PdfView({ src, name }: { src: string; name: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6 text-center">
      <p className="font-mono text-sm font-semibold text-slate-800">{name}</p>
      <p className="mt-1 text-sm text-slate-500">PDF documents open in your browser&apos;s own viewer.</p>
      <div className="mt-4 flex justify-center gap-2">
        <a href={src} target="_blank" rel="noopener" className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"><ExternalLink size={14} aria-hidden="true" />Open PDF</a>
        <a href={src} download={name} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"><Download size={14} aria-hidden="true" />Download</a>
      </div>
    </div>
  );
}
