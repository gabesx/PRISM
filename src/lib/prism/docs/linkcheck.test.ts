import { describe, expect, it } from "vitest";
import { checkDocument, crossIssues, inspectDocument } from "./linkcheck";

const paths = new Set(["README.md", "docs", "docs/guide.md", "docs/img", "docs/img/a.png", "src"]);
const issues = (md: string, doc = "docs/guide.md") => checkDocument(md, doc, paths).map((i) => [i.kind, i.target, i.reason]);

describe("checkDocument", () => {
  it("accepts links and images that exist, relative to the document or the repository root, and links to folders", () => {
    expect(issues("[a](../README.md) [b](/README.md) ![c](img/a.png) [d](img) [e](/src) [f](./guide.md#top)")).toEqual([]);
  });
  it("reports links and images whose target is not in the repository", () => {
    expect(issues("[a](missing.md)\n\n![b](img/none.png)")).toEqual([["link", "missing.md", "missing"], ["image", "img/none.png", "missing"]]);
  });
  it("reports a path that climbs out of the repository", () => {
    expect(issues("[x](../../../etc/passwd)")).toEqual([["link", "../../../etc/passwd", "outside"]]);
  });
  it("checks heading links against this document's own headings (numbered repeats included) and ignores footnote links", () => {
    expect(issues("# Intro\n\n## Setup\n## Setup\n\n[a](#intro) [b](#setup-1) [c](#nowhere) [d](#fn-1)")).toEqual([["anchor", "#nowhere", "no_heading"]]);
  });
  it("never judges web addresses, mail links or reference definitions of them", () => {
    expect(issues("[a](https://example.com/x) [b](mailto:a@b.c) [c](//cdn.example/x) [d][r]\n\n[r]: https://example.com")).toEqual([]);
    expect(issues("[d][r]\n\n[r]: gone.md")).toEqual([["link", "gone.md", "missing"]]);
  });
  it("accepts a link to the repository root", () => {
    expect(issues("[a](/) [b](..) [c](../)")).toEqual([]);
  });
  it("reports no missing file when the repository's file list is incomplete, but still what it can tell", () => {
    expect(checkDocument("[a](missing.md) [b](#nowhere)", "docs/guide.md", null).map((i) => i.target)).toEqual(["#nowhere"]);
  });
  it("checks inside a <details> written as one block, with the line in the file", () => {
    expect(checkDocument("top\n\n<details>\n<summary>S</summary>\nx\n[l](gone.md)\n</details>", "docs/guide.md", paths)).toMatchObject([{ target: "gone.md", line: 6 }]);
  });
  it("knows a place named in HTML, and collects heading links to other documents for a check across files", () => {
    const seen = inspectDocument('<a name="Top"></a>\n\n[a](#top) [b](#nope)\n\n[c](other.md#Setup) [d](other.md#gone) [e](unread.md#x) <a href="other.md#lost">f</a>', "docs/guide.md", null);
    expect(seen.issues.map((i) => i.target)).toEqual(["#nope"]);
    const other = inspectDocument("# Setup", "docs/other.md", null);
    expect(crossIssues(seen.sections, new Map([["docs/other.md", other.headings]])).map((i) => [i.doc, i.line, i.target, i.reason])).toEqual([["docs/guide.md", 5, "other.md#gone", "no_heading"], ["docs/guide.md", 5, "other.md#lost", "no_heading"]]);
  });
  it("records the line of each problem", () => {
    expect(checkDocument("ok\n\n[a](nope.md)", "README.md", paths)[0].line).toBe(3);
  });
});
