import { describe, expect, it } from "vitest";
import { fieldKind, opensSwitcher, switcherGroups } from "./switcher";

const key = (over: object = {}) => ({ key: "k", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false, ...over });
const cmd = { ctrlKey: false, metaKey: true };

describe("opensSwitcher", () => {
  it("opens on Ctrl+K and Cmd+K, also with Caps Lock on", () => {
    expect(opensSwitcher(key(), "none", false)).toBe(true);
    expect(opensSwitcher(key({ ...cmd, key: "K" }), "none", true)).toBe(true);
  });
  it("leaves other combinations, a held key and a press someone handled alone", () => {
    for (const over of [{ key: "j" }, { ctrlKey: false }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }, { defaultPrevented: true }]) expect(opensSwitcher(key(over), "none", false)).toBe(false);
  });
  it("never takes the shortcut from someone writing a text, where it is commonly insert link", () => {
    for (const mac of [true, false]) for (const over of [{}, cmd]) expect(opensSwitcher(key(over), "text", mac)).toBe(false);
  });
  it("in a one-line field on a Mac, leaves Ctrl+K (delete to the end of the line) and takes Cmd+K", () => {
    expect(opensSwitcher(key(), "line", true)).toBe(false);
    expect(opensSwitcher(key(cmd), "line", true)).toBe(true);
    expect(opensSwitcher(key(), "line", false)).toBe(true);
  });
});

describe("fieldKind", () => {
  it("tells text, one-line fields and everything else apart", () => {
    expect(fieldKind({ tagName: "TEXTAREA" })).toBe("text");
    expect(fieldKind({ tagName: "DIV", isContentEditable: true })).toBe("text");
    expect(fieldKind({ tagName: "INPUT", type: "search" })).toBe("line");
    expect(fieldKind({ tagName: "INPUT", type: "checkbox" })).toBe("none");
    expect(fieldKind({ tagName: "BODY" })).toBe("none");
    expect(fieldKind(null)).toBe("none");
  });
});

describe("switcherGroups", () => {
  const data = {
    views: [{ id: 1, name: "My open bugs", href: "/prism?q=label%3Abug" }],
    docs: [{ repositoryId: "9", repoFullName: "o/handbook", path: "guides/setup.md", ref: null, pinned: false, href: "/prism/docs/9/guides/setup.md" }],
    pulls: [{ id: 3, number: 12, title: "Fix login", repository: "o/r", state: "merged" as const }],
  };
  const titles = (q: string) => switcherGroups(q, data).map((g) => g.title);
  it("offers every page, saved view and recent document before anything is typed, but no pull requests", () => {
    expect(titles("")).toEqual(["Go to", "Saved views", "Recent documents"]);
    expect(switcherGroups("", data)[0].items.map((i) => i.href)).toEqual(["/prism", "/prism/authored", "/prism/assigned", "/prism/review-requests", "/prism/insights", "/prism/docs", "/prism/notifications"]);
  });
  it("matches words in any order and case, and drops empty groups", () => {
    expect(titles("BUGS my")).toEqual(["Saved views", "Pull requests"]);
    expect(titles("handbook setup")).toEqual(["Pull requests", "Recent documents"]);
  });
  it("names the repository, number and state of a pull request", () => {
    expect(switcherGroups("12", data)[0].items[0]).toMatchObject({ label: "Fix login", hint: "o/r#12, merged", href: "/prism/pull-requests/3" });
  });
});
