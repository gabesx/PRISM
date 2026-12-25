import { readOpenApi } from "@/lib/prism/docs/openapi";
import type { FileKind } from "@/lib/prism/docs/paths";
import DocMarkdown, { type DocContext } from "./DocMarkdown";
import { CsvView, ImageView, JsonView, PdfView } from "./FileViewers";
import OpenApiView from "./OpenApiView";

/** A code fence longer than any run of backticks in the text, so the file can never close it early. */
function fenced(lang: string, text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const f = "`".repeat(longest + 1);
  return `${f}${lang}\n${text.replace(/\n$/, "")}\n${f}\n`;
}

/** An open file, shown by its kind. `src` is where the browser loads a picture or PDF from; `text` is everything else. */
export default function DocBody({ kind, text, src, ctx }: { kind: FileKind; text: string; src: string; ctx: DocContext }) {
  const name = ctx.docPath.slice(ctx.docPath.lastIndexOf("/") + 1);
  if (kind === "pdf") return <PdfView src={src} name={name} />;
  if (kind === "image") return <ImageView src={src} name={name} />;
  if (kind === "csv") return <CsvView text={text} tab={name.toLowerCase().endsWith(".tsv")} />;
  if (kind === "markdown") return <DocMarkdown markdown={text} ctx={ctx} />;
  const source = <DocMarkdown markdown={fenced(kind, text)} ctx={{ repoId: ctx.repoId, docPath: ctx.docPath, openable: ctx.openable, ref: ctx.ref }} />;
  const api = kind === "json" || kind === "yaml" ? readOpenApi(text, kind) : null;
  if (api) {
    return (
      <div className="space-y-4">
        <OpenApiView view={api} />
        <details className="text-xs text-slate-500"><summary className="cursor-pointer">Show source</summary><div className="mt-2">{source}</div></details>
      </div>
    );
  }
  return kind === "json" ? <JsonView text={text} /> : source;
}
