import { describe, expect, it } from "vitest";
import { descriptionToText, MAX_DESCRIPTION_CHARS } from "./adf";

const p = (...content: unknown[]) => ({ type: "paragraph", content });
const t = (text: string, marks?: unknown[]) => ({ type: "text", text, ...(marks ? { marks } : {}) });
const doc = (...content: unknown[]) => ({ type: "doc", version: 1, content });

describe("descriptionToText: empty and plain", () => {
  it("returns '' (never null) for no / empty / whitespace descriptions", () => {
    for (const v of [null, undefined, "", "   \n ", doc(), doc(p()), doc(p(t("  "))), 42, true]) {
      expect(descriptionToText(v)).toBe("");
    }
  });

  it("keeps a plain-text description, normalising line endings and stripping NUL", () => {
    expect(descriptionToText("Expected: ok\r\nActual: 500\u0000")).toBe("Expected: ok\nActual: 500");
  });
});

describe("descriptionToText: ADF", () => {
  it("separates paragraphs with a blank line and keeps hard breaks", () => {
    expect(descriptionToText(doc(p(t("one"), { type: "hardBreak" }, t("two")), p(t("three"))))).toBe("one\ntwo\n\nthree");
  });

  it("renders headings with their level", () => {
    expect(descriptionToText(doc({ type: "heading", attrs: { level: 2 }, content: [t("Steps")] }, p(t("go"))))).toBe("## Steps\n\ngo");
  });

  it("renders bullet, ordered and nested lists", () => {
    const item = (...c: unknown[]) => ({ type: "listItem", content: c });
    const out = descriptionToText(
      doc(
        { type: "bulletList", content: [item(p(t("a")), { type: "orderedList", content: [item(p(t("a1"))), item(p(t("a2")))] }), item(p(t("b")))] },
        { type: "orderedList", attrs: { order: 3 }, content: [item(p(t("c")))] }
      )
    );
    expect(out).toBe("- a\n  1. a1\n  2. a2\n- b\n\n3. c");
  });

  it("renders task lists", () => {
    const out = descriptionToText(
      doc({ type: "taskList", content: [{ type: "taskItem", attrs: { state: "DONE" }, content: [t("done")] }, { type: "taskItem", attrs: { state: "TODO" }, content: [t("todo")] }] })
    );
    expect(out).toBe("[x] done\n[ ] todo");
  });

  it("keeps code blocks verbatim, fenced, with their language", () => {
    const out = descriptionToText(doc(p(t("Run:")), { type: "codeBlock", attrs: { language: "bash" }, content: [t("curl -X POST /pay\n  --data '{}'")] }));
    expect(out).toBe("Run:\n\n```bash\ncurl -X POST /pay\n  --data '{}'\n```");
  });

  it("renders tables as a header row plus rules, escaping pipes and flattening cell blocks", () => {
    const cell = (type: string, ...c: unknown[]) => ({ type, content: c });
    const out = descriptionToText(
      doc({
        type: "table",
        content: [
          { type: "tableRow", content: [cell("tableHeader", p(t("Field"))), cell("tableHeader", p(t("Value")))] },
          { type: "tableRow", content: [cell("tableCell", p(t("a|b"))), cell("tableCell", p(t("x")), p(t("y")))] },
        ],
      })
    );
    expect(out).toBe("| Field | Value |\n| --- | --- |\n| a\\|b | x y |");
  });

  it("renders quotes, rules, panels, expands, links, mentions, status and media without dropping content", () => {
    const out = descriptionToText(
      doc(
        { type: "blockquote", content: [p(t("quoted"))] },
        { type: "rule" },
        { type: "panel", attrs: { panelType: "warning" }, content: [p(t("careful"))] },
        { type: "expand", attrs: { title: "Logs" }, content: [p(t("line"))] },
        p(t("see "), t("docs", [{ type: "link", attrs: { href: "https://x.test" } }]), t(" "), { type: "mention", attrs: { id: "1", text: "@Ana" } }, t(" "), { type: "status", attrs: { text: "BLOCKED" } }),
        { type: "mediaSingle", content: [{ type: "media", attrs: { type: "file", alt: "shot.png" } }] }
      )
    );
    expect(out).toBe("> quoted\n\n---\n\n[warning] careful\n\nLogs\nline\n\nsee docs (https://x.test) @Ana [BLOCKED]\n\n[attachment: shot.png]");
  });

  it("keeps the text of node types it does not model", () => {
    expect(descriptionToText(doc({ type: "futureBlock", content: [p(t("kept"))] }))).toBe("kept");
  });
});

describe("descriptionToText: malformed and large", () => {
  it("never throws and keeps recoverable text from malformed trees", () => {
    expect(descriptionToText({ type: "doc", content: "oops" })).toBe("oops");
    expect(descriptionToText({ type: "doc", content: [null, 7, "x", p(t("ok"))] })).toBe("ok");
    expect(descriptionToText({ type: "paragraph", content: [{ type: "text", text: 5 }, t("fine")] })).toBe("fine");
    expect(descriptionToText([p(t("bare array"))])).toBe("bare array");
  });

  it("survives absurdly deep nesting", () => {
    let node: unknown = p(t("deep"));
    for (let i = 0; i < 5000; i++) node = { type: "blockquote", content: [node] };
    expect(() => descriptionToText(doc(node))).not.toThrow();
  });

  it("truncates a huge description with an explicit marker instead of silently cutting it", () => {
    const out = descriptionToText("x".repeat(MAX_DESCRIPTION_CHARS + 5000));
    expect(out.length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
    expect(out.endsWith("[… description truncated]")).toBe(true);
    expect(descriptionToText("y".repeat(MAX_DESCRIPTION_CHARS))).toHaveLength(MAX_DESCRIPTION_CHARS);
  });
});
