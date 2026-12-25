import type { Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { remarkHtmlSubset } from "./htmlSubset";
import remarkParse from "remark-parse";
import { unified, type PluggableList } from "unified";
import { MATH_OPTIONS, remarkCallouts, remarkDetails } from "./markdownPlugins";

// One reading of a Markdown document, shared by the page, the image rule (references.ts) and the link check, so the three cannot disagree about what a
// document contains: a picture the page draws is a picture the image endpoint serves.

export const DOCUMENT_PLUGINS: PluggableList = [remarkGfm, [remarkMath, MATH_OPTIONS], remarkCallouts, remarkDetails, remarkHtmlSubset];

const parser = unified().use(remarkParse).use(DOCUMENT_PLUGINS).freeze();

export function parseDocument(markdown: string): Root {
  return parser.runSync(parser.parse(markdown)) as Root;
}
