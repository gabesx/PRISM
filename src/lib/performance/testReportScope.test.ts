import { describe, expect, it } from "vitest";
import { adfToBlocks, buildScopeDraft, htmlToBlocks, parseScopeLink } from "./testReportScope";

const SITE = "https://acme.atlassian.net";

describe("parseScopeLink", () => {
  it("reads Jira and Confluence links from the configured site", () => {
    expect(parseScopeLink(`${SITE}/browse/abc-123`, SITE)).toEqual({ kind: "jira", key: "ABC-123" });
    expect(parseScopeLink(`${SITE}/wiki/spaces/ENG/pages/4567/Release+PRD`, SITE)).toEqual({ kind: "confluence", pageId: "4567" });
  });

  it("refuses other hosts, schemes, credentials and paths", () => {
    for (const link of [
      "https://evil.example.com/browse/ABC-123",
      "https://acme.atlassian.net.evil.com/browse/ABC-123",
      "http://acme.atlassian.net/browse/ABC-123",
      "https://user:pw@acme.atlassian.net/browse/ABC-123",
      "https://acme.atlassian.net:8443/browse/ABC-123",
      `${SITE}/jira/software/projects/ABC/boards/1`,
      "not a url",
    ]) {
      expect(parseScopeLink(link, SITE), link).toBeNull();
    }
  });
});

describe("buildScopeDraft", () => {
  it("puts the title and child titles in scope, and labeled children out of scope", () => {
    const draft = buildScopeDraft(
      "Checkout revamp",
      [],
      [
        { summary: "New cart page", labels: [] },
        { summary: "Gift cards", labels: ["Non-Goal"] },
        { summary: "Promo codes", labels: ["out-of-scope", "web"] },
        { summary: "new cart page", labels: [] },
      ]
    );
    expect(draft.inScope).toEqual(["Checkout revamp", "New cart page"]);
    expect(draft.outOfScope).toEqual(["Gift cards", "Promo codes"]);
  });

  it("takes out-of-scope bullets from a matching heading, up to the next heading", () => {
    const draft = buildScopeDraft(
      "PRD",
      [
        { kind: "heading", text: "Goals and Non-Goals" },
        { kind: "bullet", text: "Faster checkout" },
        { kind: "heading", text: "2. Out of Scope" },
        { kind: "bullet", text: "Gift cards" },
        { kind: "text", text: "Loyalty points" },
        { kind: "heading", text: "Timeline" },
        { kind: "bullet", text: "Q4" },
      ],
      []
    );
    expect(draft.outOfScope).toEqual(["Gift cards", "Loyalty points"]);
  });

  it("takes inline 'Out of scope:' and 'Non-goal:' lines anywhere", () => {
    const draft = buildScopeDraft(
      "PRD",
      [
        { kind: "text", text: "Out of scope: Apple Pay" },
        { kind: "bullet", text: "Non-goal - multi-currency" },
        { kind: "text", text: "Scope is large" },
      ],
      []
    );
    expect(draft.outOfScope).toEqual(["Apple Pay", "multi-currency"]);
  });

  it("leaves Out of Scope empty when the PRD has no scope section", () => {
    expect(buildScopeDraft("PRD", [{ kind: "text", text: "Just a paragraph." }], []).outOfScope).toEqual([]);
  });
});

describe("document flatteners", () => {
  it("reads headings, bullets and paragraphs from Jira's ADF", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", content: [{ type: "text", text: "Out of scope" }] },
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Gift cards" }] }] }] },
        { type: "paragraph", content: [{ type: "text", text: "Done." }] },
      ],
    };
    expect(adfToBlocks(doc)).toEqual([
      { kind: "heading", text: "Out of scope" },
      { kind: "bullet", text: "Gift cards" },
      { kind: "text", text: "Done." },
    ]);
  });

  it("reads headings, bullets and paragraphs from Confluence storage HTML", () => {
    const html = "<h2>Non-goals</h2><ul><li><p>Gift &amp; cards</p></li><li>Loyalty</li></ul><p>Tail<br/>line</p>";
    expect(htmlToBlocks(html)).toEqual([
      { kind: "heading", text: "Non-goals" },
      { kind: "bullet", text: "Gift & cards" },
      { kind: "bullet", text: "Loyalty" },
      { kind: "text", text: "Tail" },
      { kind: "text", text: "line" },
    ]);
  });
});
