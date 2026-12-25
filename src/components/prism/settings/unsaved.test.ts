import { describe, expect, it } from "vitest";
import { leavesPage } from "./unsaved";

const here = "https://prism.test/settings?tab=users";
const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
const link = (href: string, over: object = {}) => ({ href, target: "", download: "", ...over });

describe("leavesPage", () => {
  it("is true for a link to another page of the application", () => expect(leavesPage(link("https://prism.test/prism"), here, click)).toBe(true));
  it("is false within the page: another tab or a part of it", () => {
    for (const h of ["https://prism.test/settings", "https://prism.test/settings?tab=users#prism-conn"]) expect(leavesPage(link(h), here, click)).toBe(false);
  });
  it("is false when the page stays open: a new tab, a download, a click with a modifier", () => {
    const h = "https://prism.test/prism";
    expect(leavesPage(link(h, { target: "_blank" }), here, click)).toBe(false);
    expect(leavesPage(link(h, { download: "x.csv" }), here, click)).toBe(false);
    for (const over of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) expect(leavesPage(link(h), here, { ...click, ...over })).toBe(false);
  });
  it("leaves links that load a new document to the browser's own question, so nobody is asked twice", () => {
    for (const h of ["https://github.com/x", "https://prism.test/api/prism/docs/connect", "mailto:a@b.test"]) expect(leavesPage(link(h), here, click)).toBe(false);
  });
});
