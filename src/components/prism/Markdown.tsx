import hljs from "highlight.js/lib/common";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { imageNote, safeLink } from "@/lib/prism/markdownSafety";
import { MAX_TEXT } from "@/lib/prism/constants";

// Renders untrusted GitHub Markdown (a server component: none of this ships to the browser). Defence in depth, in this order:
//   1. react-markdown never interprets raw HTML (it is shown as text) and builds React elements, not an HTML string;
//   2. rehype-sanitize (GitHub's own allow-list) removes anything not on that list, including every event handler and style attribute;
//   3. our link rule: only http, https and mailto become links (lib/prism/markdownSafety.ts); our image rule: no image is ever loaded;
//   4. code is highlighted with highlight.js, whose output is escaped HTML spans around the original text.

const schema = { ...defaultSchema, attributes: { ...defaultSchema.attributes, code: [...(defaultSchema.attributes?.code ?? []), ["className", /^language-[\w+#.-]{1,30}$/]] } };

const prose = "text-sm leading-6 text-slate-800 break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0";

const components: Components = {
  a: ({ href, children }) => {
    const safe = safeLink(href);
    return safe ? (
      <a href={safe} target="_blank" rel="noopener noreferrer nofollow" className="text-indigo-700 underline hover:text-indigo-900">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    );
  },
  img: ({ src, alt }) => {
    const safe = typeof src === "string" ? safeLink(src) : null;
    return (
      <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs text-slate-600">
        {imageNote(alt)} (not loaded)
        {safe && safe.startsWith("http") && (
          <a href={safe} target="_blank" rel="noopener noreferrer nofollow" className="text-indigo-700 underline">
            open on GitHub
          </a>
        )}
      </span>
    );
  },
  code: ({ className, children }) => {
    const text = String(children ?? "");
    const lang = /language-([\w+#.-]{1,30})/.exec(className ?? "")?.[1];
    const block = !!lang || text.includes("\n");
    if (!block) return <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em]">{children}</code>;
    if (lang && hljs.getLanguage(lang)) {
      const html = hljs.highlight(text.replace(/\n$/, ""), { language: lang, ignoreIllegals: true }).value;
      return <code className={`hljs language-${lang} font-mono text-xs`} dangerouslySetInnerHTML={{ __html: html }} />;
    }
    return <code className="font-mono text-xs">{children}</code>;
  },
  pre: ({ children }) => <pre className="my-3 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3">{children}</pre>,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto">
      <table className="min-w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border border-slate-200 bg-slate-50 px-2 py-1 text-left font-semibold">{children}</th>,
  td: ({ children }) => <td className="border border-slate-200 px-2 py-1">{children}</td>,
  h1: ({ children }) => <h1 className="mb-2 mt-4 text-lg font-semibold text-slate-900">{children}</h1>,
  h2: ({ children }) => <h2 className="mb-2 mt-4 text-base font-semibold text-slate-900">{children}</h2>,
  h3: ({ children }) => <h3 className="mb-1.5 mt-3 text-sm font-semibold text-slate-900">{children}</h3>,
  h4: ({ children }) => <h4 className="mb-1.5 mt-3 text-sm font-semibold text-slate-900">{children}</h4>,
  h5: ({ children }) => <h5 className="mb-1 mt-3 text-sm font-semibold text-slate-900">{children}</h5>,
  h6: ({ children }) => <h6 className="mb-1 mt-3 text-sm font-semibold text-slate-700">{children}</h6>,
  p: ({ children }) => <p className="my-2">{children}</p>,
  ul: ({ children }) => <ul className="my-2 list-disc pl-6">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal pl-6">{children}</ol>,
  blockquote: ({ children }) => <blockquote className="my-2 border-l-4 border-slate-300 pl-3 text-slate-600">{children}</blockquote>,
  hr: () => <hr className="my-4 border-slate-200" />,
};

export default function Markdown({ children }: { children: string | null | undefined }) {
  const text = (children ?? "").slice(0, MAX_TEXT);
  return (
    <div className={prose}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeSanitize, schema]]} components={components} urlTransform={(u) => safeLink(u) ?? ""}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
