import { describe, expect, it } from "vitest";
import { checkDocument } from "./linkcheck";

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
  it("records the line of each problem", () => {
    expect(checkDocument("ok\n\n[a](nope.md)", "README.md", paths)[0].line).toBe(3);
  });
});
