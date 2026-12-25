import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ recorded: [] as unknown[], entries: [] as unknown[], scope: {} as unknown, conn: {} as unknown, page: {} as unknown }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }), notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/prism/gate", () => ({ prismPageUser: async () => ({ id: 1 }) }));
vi.mock("@/lib/prism/flags", () => ({ docsLinkingEnabled: async () => true }));
vi.mock("@/lib/prism/docs/connection", () => ({ connectionState: async () => h.conn }));
vi.mock("@/lib/prism/docs/page", () => ({ loadDocsPage: async () => h.page }));
vi.mock("@/lib/prism/docs/service", async (orig) => ({ ...(await orig<typeof import("@/lib/prism/docs/service")>()), docsScope: async () => h.scope }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => unknown) => void fn() }));
vi.mock("@/lib/prism/docs/entries", () => ({ isPinned: async () => true, listEntries: async () => h.entries, recordOpened: async (...a: unknown[]) => void h.recorded.push(a) }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
import DocsFiles from "./DocsFiles";
import DocsView from "./DocsView";
import LinkCheck from "./LinkCheck";

const repository = { id: "42", fullName: "o/web", defaultBranch: "main", isPrivate: true, isArchived: false };
const tree = { entries: [{ path: "a.md", type: "blob" as const, openable: true, kind: "markdown" as const }], empty: false, truncated: false };
const page = (document: unknown) => ({ ok: true, value: { list: { ok: true, value: { repositories: [repository], complete: true } }, open: { doc: { path: "a.md", kind: "markdown" }, tree: { ok: true, value: { repository, branch: "main", tree } }, document, lastCommit: null, imageSizes: {}, pullRequests: {} } } });
const show = async (sp: Record<string, string> = {}, docSegments: string[] | undefined = ["a.md"], repoId = "42") => renderToStaticMarkup(await DocsView({ repoId, docSegments, searchParams: Promise.resolve(sp) }));

beforeEach(() => {
  h.recorded.length = 0;
  h.entries = [];
  h.scope = { org: "o", contentsGranted: true };
  h.conn = { status: "active", githubLogin: "ayu", githubUserId: "5" };
  h.page = page({ ok: true, value: { repository, branch: "main", markdown: "# Hello" } });
});

describe("DocsView", () => {
  it("opens a document", async () => {
    expect(await show()).toContain('<h1 id="hello"');
  });
  it("says that GitHub Docs is not set up, and does not talk about pull requests", async () => {
    h.scope = null;
    const out = await show();
    expect(out).toContain("has not been set up yet");
    expect(out).not.toMatch(/pull request/i);
  });
  it("links back to the document and branch that were asked for, both for a first link and for a reconnect", async () => {
    const next = encodeURIComponent("/prism/docs/42/a.md?ref=feat%2Fx");
    for (const status of ["none", "needs_reconnect"]) {
      h.conn = { status };
      expect(await show({ ref: "feat/x" }), status).toContain(`/api/prism/docs/connect?next=${next}"`);
    }
  });
  it("offers GitHub for a file that is too large to show", async () => {
    h.page = page({ ok: false, failure: { status: 413, code: "too_large", message: "This file is too large to show here." } });
    const out = await show();
    expect(out).toContain("File too large");
    expect(out).toContain('href="https://github.com/o/web/blob/main/a.md"');
  });
  it("remembers a document that was asked for and shown, and offers its pin; not a README shown by default, a single version, or a failure", async () => {
    const out = await show();
    expect(h.recorded).toEqual([[1, "5", { repoId: "42", repoFullName: "o/web", path: "a.md", ref: null }]]);
    expect(out).toMatch(/aria-pressed="true" aria-label="Pin document"/);
    h.recorded.length = 0;
    expect(await show({}, [])).not.toContain("Pin document");
    const old = await show({ ref: "a".repeat(40) });
    expect(old).not.toContain("Pin document");
    h.page = page({ ok: false, failure: { status: 404, code: "not_found", message: "Not found." } });
    await show();
    expect(h.recorded).toEqual([]);
  });
  it("lists the person's pinned and recent documents on the start page", async () => {
    const item = { repositoryId: "42", repoFullName: "o/web", path: "docs/x.md", ref: null, openedAt: new Date().toISOString(), href: "/prism/docs/42/docs/x.md" };
    h.entries = [{ ...item, pinned: true }, { ...item, path: "y.md", href: "/prism/docs/42/y.md", pinned: false }];
    const out = renderToStaticMarkup(await DocsView({ searchParams: Promise.resolve({}) }));
    expect(out).toMatch(/aria-label="Pinned documents"[\s\S]*href="\/prism\/docs\/42\/docs\/x\.md"[\s\S]*aria-label="Recently opened"[\s\S]*href="\/prism\/docs\/42\/y\.md"/);
  });
  it("is a 404 for a repository that is not one of the person's own", async () => {
    await expect(show({}, undefined, "43")).rejects.toThrow("NOT_FOUND");
  });
});

describe("DocsFiles", () => {
  const find = (node: ReactNode, type: unknown): ReactElement | null => {
    if (Array.isArray(node)) { for (const n of node) { const f = find(n, type); if (f) return f; } return null; }
    if (!isValidElement(node)) return null;
    return node.type === type ? node : find((node.props as { children?: ReactNode }).children, type);
  };
  it("gives the link check a new identity per branch, so one branch's results never show as another's", () => {
    const on = (branch: string) => find(DocsFiles({ repositories: [], repository, branch, refQuery: branch === "main" ? null : branch, tree, tab: "docs", dir: "", activePath: null, askedPath: null }), LinkCheck);
    expect(on("main")!.key).not.toBeNull();
    expect(on("main")!.key).not.toBe(on("dev")!.key);
  });
});
