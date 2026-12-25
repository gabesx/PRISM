import { readFileSync } from "node:fs";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";
import { expect, test, type Page } from "@playwright/test";
import { axeViolations, setTheme } from "./helpers";

// The parts of GitHub Docs that only appear with a document, which comes from the GitHub API and cannot be seeded. As in zoomImage.spec.ts, the REAL components
// are bundled and mounted on a bare page, here with the application's own stylesheet; next/link is a plain link and fetch answers from the table below.
const ANSWERS = {
  history: { commits: [{ sha: "a".repeat(40), message: "Explain the setup", date: "2026-01-02T00:00:00Z", authorName: "Alice", authorLogin: "alice" }], more: true },
  older: { commits: [{ sha: "b".repeat(40), message: "First version", date: "2026-01-01T00:00:00Z", authorName: "Bob", authorLogin: null }], more: false },
  change: { status: "modified", previousPath: null, additions: 1, deletions: 1, truncated: false, lines: [{ kind: "del", oldNo: 1, newNo: null, text: "old words" }, { kind: "add", oldNo: null, newNo: 1, text: "new words" }] },
  search: { hits: [{ repositoryId: "9", repoFullName: "e2e-org/handbook", path: "guides/setup.md", fragments: ["how to set up"] }] },
};
const ENTRY = `import { useState } from "react"; import { createRoot } from "react-dom/client";
  import DocHistory from "@/components/prism/docs/DocHistory"; import DocSearch from "@/components/prism/docs/DocSearch"; import FilesPane from "@/components/prism/docs/FilesPane"; import FileTree from "@/components/prism/docs/FileTree"; import PinButton from "@/components/prism/docs/PinButton";
  const file = (path) => ({ kind: "file", name: path.split("/").pop(), path, openable: true });
  const nodes = [{ kind: "folder", name: "guides", path: "guides", children: [file("guides/setup.md"), file("guides/usage.md")] }, { kind: "folder", name: "notes", path: "notes", children: [file("notes/today.md")] }, file("README.md")];
  function App() {
    const [doc, setDoc] = useState("README.md");
    return <main><h1>Docs parts</h1><button onClick={() => setDoc("guides/setup.md")}>open setup</button><button onClick={() => setDoc("README.md")}>open readme</button>
      <FilesPane key={doc} repoId="9" activePath={doc}><FileTree nodes={nodes} activePath={doc} open={new Set(["guides", "notes"])} href={(p) => "#" + p} /></FilesPane>
      <DocSearch repository={{ id: "9", defaultBranch: "main", branch: "main" }} /><PinButton repositoryId="9" path="README.md" docRef={null} pinned={false} /><DocHistory repoId="9" path="README.md" docRef={null} /></main>;
  }
  createRoot(document.getElementById("root")).render(<App />);`;
let bundle = "";
let css = "";

test.beforeAll(async () => {
  const r = await build({
    stdin: { contents: ENTRY, loader: "jsx", resolveDir: process.cwd(), sourcefile: "entry.jsx" },
    bundle: true, format: "iife", jsx: "automatic", tsconfig: "tsconfig.json", write: false, define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{
      name: "plain-link",
      setup(b) {
        b.onResolve({ filter: /^next\/link$/ }, () => ({ path: "link", namespace: "plain" }));
        b.onLoad({ filter: /.*/, namespace: "plain" }, () => ({ contents: 'import { createElement } from "react"; export default ({ prefetch, ...p }) => createElement("a", p);', resolveDir: process.cwd() }));
      },
    }],
  });
  bundle = r.outputFiles[0].text;
  css = (await postcss([tailwind()]).process(readFileSync("src/app/globals.css", "utf8"), { from: "src/app/globals.css" })).css;
});

async function mount(page: Page) {
  await page.setContent('<!doctype html><html lang="en"><head><title>Docs parts</title></head><body><div id="root"></div></body></html>');
  await page.addStyleTag({ content: css });
  await page.evaluate(({ js, answers }) => {
    const sent: { url: string; method: string; body: unknown }[] = [];
    Object.assign(window, { sent });
    window.fetch = async (input, init) => {
      const url = String(input);
      sent.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      const answer = url.includes("/history") ? (url.includes("page=2") ? answers.older : answers.history) : url.includes("/change") ? answers.change : url.includes("/search") ? answers.search : { success: true };
      return Response.json(answer);
    };
    (0, eval)(js);
  }, { js: bundle, answers: ANSWERS });
  await expect(page.getByRole("list", { name: "Repository files" })).toBeVisible();
}
const sent = (page: Page) => page.evaluate(() => (window as unknown as { sent: { url: string; method: string; body: unknown }[] }).sent);

test("history lists the versions, shows what changed in one, and reads older ones", async ({ page }) => {
  await mount(page);
  await page.getByRole("button", { name: "History" }).click();
  const versions = page.getByRole("list", { name: "Versions of this document" });
  await expect(versions.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Open this version aaaaaaa" })).toBeVisible();
  await page.getByRole("button", { name: "What changed in aaaaaaa" }).click();
  await expect(page.getByRole("region", { name: "Changes" })).toContainText("Added: new words");
  await expect(page.getByRole("region", { name: "Changes" })).toContainText("Removed: old words");
  await page.getByRole("button", { name: "Show older versions" }).click();
  await expect(versions.getByText("First version")).toBeVisible();
  await expect(page.getByRole("button", { name: "Show older versions" })).toHaveCount(0);
});

test("the file filter finds by name, and a closed folder stays closed on the next document unless that is in it", async ({ page }) => {
  await mount(page);
  const filter = page.getByRole("searchbox", { name: "Filter files by name" });
  await filter.fill("setup");
  await expect(page.getByRole("list", { name: "Matching files" }).getByRole("link")).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Repository files" })).toBeHidden();
  await filter.fill("");
  const folder = (name: string) => page.locator(`details[data-folder="${name}"]`);
  await folder("notes").locator("summary").click();
  await folder("guides").locator("summary").click();
  await expect(folder("notes")).not.toHaveAttribute("open");
  await page.getByRole("button", { name: "open setup" }).click();
  await expect(folder("notes")).not.toHaveAttribute("open");
  await expect(folder("guides")).toHaveAttribute("open");
});

test("a document is pinned with a toggle button that says its state", async ({ page }) => {
  await mount(page);
  const pin = page.getByRole("button", { name: "Pin document" });
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  await pin.click();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  expect((await sent(page)).at(-1)).toMatchObject({ method: "PATCH", body: { repositoryId: "9", path: "README.md", ref: null, pinned: true } });
});

test("a search covers the open repository, or all of them when asked", async ({ page }) => {
  await mount(page);
  const box = page.getByRole("searchbox", { name: "Search in documents" });
  await box.fill("set up");
  await box.press("Enter");
  await expect(page.getByRole("list", { name: "Search results" }).getByRole("link", { name: /guides\/setup\.md/ })).toBeVisible();
  expect((await sent(page)).at(-1)!.url).toContain("repositoryId=9");
  await page.getByRole("checkbox", { name: "Search all my repositories" }).check();
  await box.press("Enter");
  await expect.poll(async () => (await sent(page)).at(-1)!.url).toContain("scope=all");
});

for (const theme of ["light", "dark"] as const) {
  test(`these parts have no accessibility violations in ${theme} mode`, async ({ page }) => {
    await mount(page);
    await page.getByRole("button", { name: "History" }).click();
    await page.getByRole("button", { name: "What changed in aaaaaaa" }).click();
    await expect(page.getByRole("region", { name: "Changes" })).toBeVisible();
    await page.getByRole("searchbox", { name: "Search in documents" }).fill("set up");
    await page.getByRole("searchbox", { name: "Search in documents" }).press("Enter");
    await expect(page.getByRole("list", { name: "Search results" })).toBeVisible();
    await setTheme(page, theme);
    expect(await axeViolations(page)).toEqual([]);
  });
}
