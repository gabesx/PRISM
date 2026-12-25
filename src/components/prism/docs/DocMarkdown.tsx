import hljs from "highlight.js/lib/common";
import Link from "next/link";
import { isValidElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { imageNote, safeLink } from "@/lib/prism/markdownSafety";
import { docHref } from "@/lib/prism/docs/href";
import { imageContentType, resolveTarget } from "@/lib/prism/docs/paths";
import { createSlugger } from "@/lib/prism/docs/slug";
import Callout from "./Callout";
import MermaidDiagram from "./MermaidDiagram";
import CopyButton from "./CopyButton";
import ZoomImage from "./ZoomImage";
import { remarkAutolinks } from "@/lib/prism/docs/markdownPlugins";
import { DOCUMENT_PLUGINS } from "@/lib/prism/docs/parse";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { sqlTables } from "./SqlTables";

// Renders a repository Markdown document (a server component). Same defences as the pull request renderer (raw HTML never rendered: a small safe
// part of it becomes ordinary nodes, see lib/prism/docs/htmlSubset.ts, the rest is shown as text; GitHub's
// sanitize allow-list, safe links only, highlighted code) PLUS what a document needs:
//   * heading ids and anchors (GitHub-style slugs, numbered on repeats) so a link to a section works;
//   * relative links stay inside the repository: a file the reader can show becomes a PRISM route (only if it is in the tree), a heading link stays on the
//     page, anything else (an unsupported file, a folder, a path that climbs out of the repository) is plain text, never a link;
//   * an image that lives in the repository loads through the authenticated image endpoint, scoped to this document; an image on another host
//     is never loaded (it would reveal the reader to a third party).

const schema = {
  ...defaultSchema,
  // The only ids that reach this point are our own footnote ones and the places named in HTML, which already carry the "user-content-" prefix; a second one would break their links.
  clobberPrefix: "",
  attributes: { ...defaultSchema.attributes, blockquote: [...(defaultSchema.attributes?.blockquote ?? []), "dataCallout"], details: [...(defaultSchema.attributes?.details ?? []), "open"], code: [...(defaultSchema.attributes?.code ?? []), ["className", /^language-[\w+#.-]{1,30}$/]] },
};

type HastNode = { type?: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };
const textOf = (n: HastNode | undefined): string => (!n ? "" : n.type === "text" ? (n.value ?? "") : (n.children ?? []).map(textOf).join(""));

/** Marks the pictures inside a link (a badge): they are drawn without a control of their own, because a link cannot hold a button or another link. */
function rehypeLinkedImages() {
  const walk = (node: HastNode, linked: boolean) => {
    if (linked && node.tagName === "img") node.properties = { ...node.properties, dataLinked: true };
    for (const c of node.children ?? []) walk(c, linked || node.tagName === "a");
  };
  return (tree: HastNode) => walk(tree, false);
}

/** The size to draw a picture at: the one the document asks for (HTML width, height), in the picture's real proportions when those are known. */
export function shownSize(asked: Record<string, unknown> | undefined, real: { width: number; height: number } | undefined): { width?: number; height?: number } {
  const n = (v: unknown) => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : undefined);
  const w = n(asked?.width);
  const h = n(asked?.height);
  if (w === undefined && h === undefined) return { width: real?.width, height: real?.height };
  if (!real) return { width: w, height: h };
  return w !== undefined ? { width: w, height: Math.max(1, Math.round((real.height * w) / real.width)) } : { width: Math.max(1, Math.round((real.width * h!) / real.height)), height: h };
}

function imageSrc(repoId: string, docPath: string, imagePath: string, ref: string | null): string {
  return `/api/prism/docs/image?${new URLSearchParams({ repositoryId: repoId, doc: docPath, path: imagePath, ...(ref ? { ref } : {}) }).toString()}`;
}

export type DocContext = { repoId: string; docPath: string; openable: ReadonlySet<string>; /** "owner/name" of this repository, for #123, @user and commit links. */ repoFullName?: string; /** Pull request number -> PRISM id, for the ones PRISM has synchronised. */ prs?: Readonly<Record<number, number>>; /** The branch being read; null is the default branch. */ ref?: string | null; /** Pixel size of the repository pictures this document embeds (path -> size), where it could be read; a picture without an entry gets no width/height. */ imageSizes?: Readonly<Record<string, { width: number; height: number }>> };

/** Text alignment asked for with align="center" (GitHub's sanitiser lets the attribute through; here only as a class). */
const aligned = (node: { properties: Record<string, unknown> } | undefined) => (node?.properties.align === "center" ? " text-center [&_button]:mx-auto [&_img]:mx-auto" : node?.properties.align === "right" ? " text-right [&_button]:ml-auto [&_img]:ml-auto" : "");

function heading(level: 1 | 2 | 3 | 4 | 5 | 6, slug: (t: string) => string, cls: string): Components["h1"] {
  const Tag = `h${level}` as "h1";
  const Heading: Components["h1"] = ({ node, children }) => {
    const id = String(node?.properties.id ?? "") || slug(textOf(node as HastNode)); // the footnotes heading brings its own, which the references point at
    return (
      <Tag id={id} className={`group scroll-mt-4 ${cls}${aligned(node)}`}>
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
    a: ({ href, id, children, "aria-label": label, "aria-describedby": describedBy }) => {
      if (href && /^\/prism\/pull-requests\/\d{1,9}$/.test(href)) return <a href={href} className="text-indigo-700 underline hover:text-indigo-900">{children}</a>; // a PRISM link made by the autolinker
      const t = resolveTarget(ctx.docPath, href);
      if (t.kind === "anchor") return <a href={`#${encodeURIComponent(t.fragment)}`} id={id} aria-label={label} aria-describedby={describedBy} className="text-indigo-700 underline hover:text-indigo-900">{children}</a>;
      if (t.kind === "repo") {
        return ctx.openable.has(t.path) ? (
          <Link prefetch={false} href={docHref(ctx.repoId, t.path, t.fragment, ctx.ref ?? null)} className="text-indigo-700 underline hover:text-indigo-900">{children}</Link>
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
    img: ({ node, src, alt }) => {
      const linked = Boolean(node?.properties.dataLinked);
      const t = resolveTarget(ctx.docPath, typeof src === "string" ? src : null);
      if (t.kind === "repo" && imageContentType(t.path)) {
        const name = t.path.slice(t.path.lastIndexOf("/") + 1);
        const picture = { src: imageSrc(ctx.repoId, ctx.docPath, t.path, ctx.ref ?? null), ...shownSize(node?.properties, ctx.imageSizes?.[t.path]), className: "my-3 h-auto max-w-full rounded border border-slate-200" };
        // eslint-disable-next-line @next/next/no-img-element -- same-origin authenticated image: nothing for the image optimizer to fetch
        return linked ? <img {...picture} alt={alt || name} loading="lazy" /> : <ZoomImage {...picture} alt={alt ?? ""} name={name} />;
      }
      const safe = t.kind === "external" ? safeLink(t.href) : null;
      return (
        <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs text-slate-600">
          {imageNote(alt)} (not loaded)
          {!linked && safe?.startsWith("http") && (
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
        const tables = sqlTables(String(code.children ?? ""));
        if (tables) return tables;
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
    p: ({ node, children }) => <p className={`my-3${aligned(node)}`}>{children}</p>,
    div: ({ node, children }) => <div className={`my-3${aligned(node)}`}>{children}</div>,
    kbd: ({ children }) => <kbd className="rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 font-mono text-[0.8em] text-slate-700">{children}</kbd>,
    ul: ({ className, children }) => <ul className={`my-3 pl-6 ${className?.includes("contains-task-list") ? "list-none pl-1" : "list-disc"}`}>{children}</ul>,
    ol: ({ children }) => <ol className="my-3 list-decimal pl-6">{children}</ol>,
    li: ({ id, children }) => <li id={id} className="my-1">{children}</li>,
    input: ({ type, checked }) => (type === "checkbox" ? <input type="checkbox" checked={!!checked} disabled readOnly aria-label={checked ? "Done" : "Not done"} className="mr-2 align-middle" /> : null),
    blockquote: ({ node, children }) => {
      const kind = String((node?.properties as { dataCallout?: unknown } | undefined)?.dataCallout ?? "");
      return <Callout kind={kind}>{children}</Callout>;
    },
    hr: () => <hr className="my-6 border-slate-200" />,
  };
}

export default function DocMarkdown({ markdown, ctx }: { markdown: string; ctx: DocContext }) {
  return (
    <div className="text-[0.9375rem] leading-7 text-slate-800 break-words [&>*:first-child]:mt-0">
      <ReactMarkdown
        remarkPlugins={[...DOCUMENT_PLUGINS, ...(ctx.repoFullName ? [[remarkAutolinks, { repo: ctx.repoFullName, prs: ctx.prs ?? {} }] as [typeof remarkAutolinks, Parameters<typeof remarkAutolinks>[0]]] : [])]}
        // Math is typeset AFTER sanitising: only the plain math markers survive the allow-list, and KaTeX's own output (which the allow-list would strip) is not user markup. `trust` stays off, so \href, \url and friends are refused.
        rehypePlugins={[[rehypeSanitize, schema], rehypeLinkedImages, [rehypeKatex, { throwOnError: false, trust: false, strict: "ignore", maxExpand: 1000, maxSize: 30 }]]} components={docComponents(ctx)} urlTransform={(u) => u}>
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
