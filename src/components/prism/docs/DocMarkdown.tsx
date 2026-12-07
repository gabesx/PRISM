import hljs from "highlight.js/lib/common";
import { isValidElement, type ReactNode } from "react";
import { Info, Lightbulb, MessageSquareWarning, OctagonAlert, TriangleAlert } from "lucide-react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { imageNote, safeLink } from "@/lib/prism/markdownSafety";
import { imageContentType, resolveTarget } from "@/lib/prism/docs/paths";
import { createSlugger } from "@/lib/prism/docs/slug";
import MermaidDiagram from "./MermaidDiagram";
import CopyButton from "./CopyButton";
import ZoomImage from "./ZoomImage";
import { remarkAutolinks, remarkCallouts, remarkDetails } from "@/lib/prism/docs/markdownPlugins";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { erDiagram, parseCreateTables, type SqlTable } from "@/lib/prism/docs/sqlTables";

// Renders a repository Markdown document (a server component). Same defences as the pull request renderer (raw HTML shown as text, GitHub's
// sanitize allow-list, safe links only, highlighted code) PLUS what a document needs:
//   * heading ids and anchors (GitHub-style slugs, numbered on repeats) so a link to a section works;
//   * relative links stay inside the repository: a Markdown file becomes a PRISM route (only if it is in the tree), a heading link stays on the
//     page, anything else (a source file, a folder, a path that climbs out of the repository) is plain text, never a link;
//   * an image that lives in the repository loads through the authenticated image endpoint, scoped to this document; an image on another host
//     is never loaded (it would reveal the reader to a third party).

const schema = {
  ...defaultSchema,
  attributes: { ...defaultSchema.attributes, blockquote: [...(defaultSchema.attributes?.blockquote ?? []), "dataCallout"], details: [...(defaultSchema.attributes?.details ?? []), "open"], code: [...(defaultSchema.attributes?.code ?? []), ["className", /^language-[\w+#.-]{1,30}$/]] },
};

type HastNode = { type?: string; value?: string; children?: HastNode[] };
const textOf = (n: HastNode | undefined): string => (!n ? "" : n.type === "text" ? (n.value ?? "") : (n.children ?? []).map(textOf).join(""));

export function docHref(repoId: string, path: string, fragment = "", ref: string | null = null): string {
  return `/prism/docs/${repoId}/${path.split("/").map(encodeURIComponent).join("/")}${ref ? `?${new URLSearchParams({ ref }).toString()}` : ""}${fragment ? `#${encodeURIComponent(fragment)}` : ""}`;
}
function imageSrc(repoId: string, docPath: string, imagePath: string, ref: string | null): string {
  return `/api/prism/docs/image?${new URLSearchParams({ repositoryId: repoId, doc: docPath, path: imagePath, ...(ref ? { ref } : {}) }).toString()}`;
}

export type DocContext = { repoId: string; docPath: string; openable: ReadonlySet<string>; /** "owner/name" of this repository, for #123, @user and commit links. */ repoFullName?: string; /** Pull request number -> PRISM id, for the ones PRISM has synchronised. */ prs?: Readonly<Record<number, number>>; /** The branch being read; null is the default branch. */ ref?: string | null; /** Pixel size of the repository pictures this document embeds (path -> size), where it could be read; a picture without an entry gets no width/height. */ imageSizes?: Readonly<Record<string, { width: number; height: number }>> };

const CALLOUTS: Record<string, { label: string; icon: typeof Info; box: string; title: string }> = {
  note: { label: "Note", icon: Info, box: "border-sky-500 bg-sky-50", title: "text-sky-800" },
  tip: { label: "Tip", icon: Lightbulb, box: "border-emerald-500 bg-emerald-50", title: "text-emerald-800" },
  important: { label: "Important", icon: MessageSquareWarning, box: "border-violet-500 bg-violet-50", title: "text-violet-800" },
  warning: { label: "Warning", icon: TriangleAlert, box: "border-amber-500 bg-amber-50", title: "text-amber-800" },
  caution: { label: "Caution", icon: OctagonAlert, box: "border-red-500 bg-red-50", title: "text-red-800" },
};

const KEY_STYLE = { PK: "bg-amber-400/20 text-amber-200", FK: "bg-sky-400/20 text-sky-200", UK: "bg-violet-400/20 text-violet-200" } as const;

/** A CREATE TABLE as a table card: type, column, key badges. The original SQL stays one click away. */
function TableCard({ table }: { table: SqlTable }) {
  return (
    <table className="w-full min-w-[18rem] max-w-md border-collapse overflow-hidden rounded-lg border border-blue-700/70 bg-slate-950 text-[0.8125rem] text-slate-100">
      <caption className="border-b border-blue-700/70 bg-slate-950 px-3 py-2 text-center text-sm font-semibold uppercase tracking-wide text-white">{table.name}</caption>
      <tbody>
        {table.columns.map((c, i) => (
          <tr key={c.name} className={i % 2 ? "bg-slate-900" : "bg-slate-800/80"}>
            <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs text-sky-200">{c.type}</td>
            <td className="px-3 py-1.5 font-mono text-xs font-medium">{c.name}</td>
            <td className="w-24 whitespace-nowrap px-3 py-1.5 text-right">
              {c.keys.map((k) => <span key={k} className={`ml-1 rounded px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold ${KEY_STYLE[k]}`}>{k}</span>)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function heading(level: 1 | 2 | 3 | 4 | 5 | 6, slug: (t: string) => string, cls: string): Components["h1"] {
  const Tag = `h${level}` as "h1";
  const Heading: Components["h1"] = ({ node, children }) => {
    const id = slug(textOf(node as HastNode));
    return (
      <Tag id={id} className={`group scroll-mt-4 ${cls}`}>
        {children}
        <a href={`#${id}`} aria-label="Link to this section" className="ml-2 text-slate-500 no-underline opacity-0 hover:text-indigo-700 focus:opacity-100 group-hover:opacity-100">
          #
        </a>
      </Tag>
    );
  };
  return Heading;
}

function docComponents(ctx: DocContext): Components {
  const slug = createSlugger();
  return {
    a: ({ href, children }) => {
      if (href && /^\/prism\/pull-requests\/\d{1,9}$/.test(href)) return <a href={href} className="text-indigo-700 underline hover:text-indigo-900">{children}</a>; // a PRISM link made by the autolinker
      const t = resolveTarget(ctx.docPath, href);
      if (t.kind === "anchor") return <a href={`#${encodeURIComponent(t.fragment)}`} className="text-indigo-700 underline hover:text-indigo-900">{children}</a>;
      if (t.kind === "repo") {
        return ctx.openable.has(t.path) ? (
          <a href={docHref(ctx.repoId, t.path, t.fragment, ctx.ref ?? null)} className="text-indigo-700 underline hover:text-indigo-900">{children}</a>
        ) : (
          <span>{children}</span>
        );
      }
      const safe = t.kind === "external" ? safeLink(t.href) : null;
      return safe ? (
        <a href={safe} target="_blank" rel="noopener noreferrer nofollow" className="text-indigo-700 underline hover:text-indigo-900">{children}</a>
      ) : (
        <span>{children}</span>
      );
    },
    img: ({ src, alt }) => {
      const t = resolveTarget(ctx.docPath, typeof src === "string" ? src : null);
      if (t.kind === "repo" && imageContentType(t.path)) {
        return <ZoomImage src={imageSrc(ctx.repoId, ctx.docPath, t.path, ctx.ref ?? null)} alt={alt ?? ""} name={t.path.slice(t.path.lastIndexOf("/") + 1)} width={ctx.imageSizes?.[t.path]?.width} height={ctx.imageSizes?.[t.path]?.height} className="my-3 h-auto max-w-full rounded border border-slate-200" />;
      }
      const safe = t.kind === "external" ? safeLink(t.href) : null;
      return (
        <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs text-slate-600">
          {imageNote(alt)} (not loaded)
          {safe?.startsWith("http") && (
            <a href={safe} target="_blank" rel="noopener noreferrer nofollow" className="text-indigo-700 underline">open</a>
          )}
        </span>
      );
    },
    code: ({ className, children }) => {
      const text = String(children ?? "");
      const lang = /language-([\w+#.-]{1,30})/.exec(className ?? "")?.[1];
      if (!lang && !text.includes("\n")) return <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em]">{children}</code>;
      if (lang && hljs.getLanguage(lang)) {
        const html = hljs.highlight(text.replace(/\n$/, ""), { language: lang, ignoreIllegals: true }).value;
        return <code className={`hljs language-${lang} font-mono text-[0.85em]`} dangerouslySetInnerHTML={{ __html: html }} />;
      }
      return <code className="font-mono text-[0.85em]">{children}</code>;
    },
    pre: ({ children }: { children?: ReactNode }) => {
      const code = isValidElement(children) ? (children.props as { className?: string; children?: ReactNode }) : null;
      if (code && /\blanguage-mermaid\b/.test(code.className ?? "")) return <MermaidDiagram source={String(code.children ?? "").replace(/\n$/, "")} />;
      if (code && /\blanguage-sql\b/.test(code.className ?? "")) {
        const sql = String(code.children ?? "");
        const tables = parseCreateTables(sql);
        const er = erDiagram(tables);
        if (tables.length) {
          return (
            <figure className="my-4 space-y-3">
              <div className="flex flex-wrap gap-4">{tables.map((t, i) => <TableCard key={`${t.name}-${i}`} table={t} />)}</div>
              {er && <MermaidDiagram source={er} />}
              <details className="text-xs text-slate-500"><summary className="cursor-pointer">Show SQL</summary><pre className="mt-2 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[0.85em] text-slate-800">{sql}</pre></details>
            </figure>
          );
        }
      }
      const raw = code ? String(code.children ?? "").replace(/\n$/, "") : "";
      return (
        <div className="group/code relative my-4">
          <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3">{children}</pre>
          {raw && <CopyButton text={raw} />}
        </div>
      );
    },
    summary: ({ children }) => <summary className="cursor-pointer select-none font-medium text-slate-800 hover:text-slate-900">{children}</summary>,
    details: ({ children }) => <details className="my-3 rounded-lg border border-slate-200 bg-slate-50/60 px-4 py-2 [&[open]>summary]:mb-2 [&[open]>summary]:border-b [&[open]>summary]:border-slate-200 [&[open]>summary]:pb-2">{children}</details>,
    table: ({ children }) => (
      <div className="my-4 overflow-x-auto">
        <table className="min-w-full border-collapse text-[0.95em]">{children}</table>
      </div>
    ),
    th: ({ children }) => <th className="border border-slate-200 bg-slate-50 px-3 py-1.5 text-left font-semibold">{children}</th>,
    td: ({ children }) => <td className="border border-slate-200 px-3 py-1.5 align-top">{children}</td>,
    h1: heading(1, slug, "mb-3 mt-6 border-b border-slate-200 pb-2 text-[1.75em] font-semibold text-slate-900"),
    h2: heading(2, slug, "mb-3 mt-6 border-b border-slate-100 pb-1.5 text-[1.45em] font-semibold text-slate-900"),
    h3: heading(3, slug, "mb-2 mt-5 text-[1.2em] font-semibold text-slate-900"),
    h4: heading(4, slug, "mb-2 mt-4 text-[1.05em] font-semibold text-slate-900"),
    h5: heading(5, slug, "mb-1.5 mt-4 text-[1em] font-semibold text-slate-900"),
    h6: heading(6, slug, "mb-1.5 mt-4 text-[1em] font-semibold text-slate-700"),
    p: ({ children }) => <p className="my-3">{children}</p>,
    ul: ({ className, children }) => <ul className={`my-3 pl-6 ${className?.includes("contains-task-list") ? "list-none pl-1" : "list-disc"}`}>{children}</ul>,
    ol: ({ children }) => <ol className="my-3 list-decimal pl-6">{children}</ol>,
    li: ({ children }) => <li className="my-1">{children}</li>,
    input: ({ type, checked }) => (type === "checkbox" ? <input type="checkbox" checked={!!checked} disabled readOnly aria-label={checked ? "Done" : "Not done"} className="mr-2 align-middle" /> : null),
    blockquote: ({ node, children }) => {
      const kind = String((node?.properties as { dataCallout?: unknown } | undefined)?.dataCallout ?? "");
      const style = CALLOUTS[kind];
      if (!style) return <blockquote className="my-3 border-l-4 border-slate-300 pl-4 text-slate-600">{children}</blockquote>;
      const Icon = style.icon;
      return (
        <aside role="note" aria-label={style.label} className={`my-4 rounded-lg border-l-4 px-4 py-2.5 ${style.box}`}>
          <p className={`mb-1 flex items-center gap-1.5 text-sm font-semibold ${style.title}`}><Icon size={16} aria-hidden="true" />{style.label}</p>
          <div className="text-slate-800 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">{children}</div>
        </aside>
      );
    },
    hr: () => <hr className="my-6 border-slate-200" />,
  };
}

export default function DocMarkdown({ markdown, ctx }: { markdown: string; ctx: DocContext }) {
  return (
    <div className="text-[0.9375rem] leading-7 text-slate-800 break-words [&>*:first-child]:mt-0">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: false }], remarkCallouts, remarkDetails, ...(ctx.repoFullName ? [[remarkAutolinks, { repo: ctx.repoFullName, prs: ctx.prs ?? {} }] as [typeof remarkAutolinks, Parameters<typeof remarkAutolinks>[0]]] : [])]}
        // Math is typeset AFTER sanitising: only the plain math markers survive the allow-list, and KaTeX's own output (which the allow-list would strip) is not user markup. `trust` stays off, so \href, \url and friends are refused.
        rehypePlugins={[[rehypeSanitize, schema], [rehypeKatex, { throwOnError: false, trust: false, strict: "ignore", maxExpand: 1000, maxSize: 30 }]]} components={docComponents(ctx)} urlTransform={(u) => u}>
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
