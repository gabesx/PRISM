import { build } from "esbuild";
import { expect, test, type Page } from "@playwright/test";

// PERF-01: a picture with a known size reserves its space before it arrives, so the text below does not jump. The REAL ZoomImage, with the same
// classes the document renderer gives it, on a bare page; the image is served late by Playwright. A picture with NO known size gets no reservation
// at all (no default ratio): the old behaviour, deliberately.
const IMG = "http://img.test/wide.svg";
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="450"><rect width="900" height="450" fill="#cbd5e1"/></svg>`;
let bundle = "";

test.beforeAll(async () => {
  const r = await build({
    stdin: {
      contents: `import { createRoot } from "react-dom/client"; import ZoomImage from "@/components/prism/docs/ZoomImage";
        const cls = "my-3 h-auto max-w-full rounded border border-slate-200";
        const sized = new URLSearchParams(location.search).has("sized");
        createRoot(document.getElementById("root")!).render(<div style={{ maxWidth: 700, font: "16px sans-serif" }}><p>Intro paragraph.</p>
          <ZoomImage src="${IMG}" alt="Architecture" width={sized ? 900 : undefined} height={sized ? 450 : undefined} className={cls} />
          <p id="below">Paragraph below the picture.</p>{Array.from({ length: 14 }, (_, i) => <p key={i}>More text, as in a real document. Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>)}</div>);`,
      loader: "tsx", resolveDir: process.cwd(), sourcefile: "entry.tsx",
    },
    bundle: true, format: "iife", jsx: "automatic", tsconfig: "tsconfig.json", write: false, define: { "process.env.NODE_ENV": '"production"' },
  });
  bundle = r.outputFiles[0].text;
});

async function run(page: Page, sized: boolean) {
  await page.route(IMG, async (route) => { await new Promise((r) => setTimeout(r, 900)); await route.fulfill({ contentType: "image/svg+xml", body: SVG }); });
  await page.route("http://host.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="en"><head><title>t</title></head><body style="margin:20px"><div id="root"></div></body></html>' }));
  await page.goto(`http://host.test/${sized ? "?sized" : ""}`);
  await page.evaluate(() => { (window as unknown as { __cls: number }).__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value; }).observe({ type: "layout-shift", buffered: true }); });
  await page.evaluate((js) => (0, eval)(js), bundle);
  const trigger = page.getByRole("button", { name: "Enlarge: Architecture" });
  await expect(trigger).toBeVisible();
  const before = await page.evaluate(() => ({ img: document.images[0].getBoundingClientRect().height, below: document.getElementById("below")!.getBoundingClientRect().top, complete: document.images[0].complete }));
  await expect.poll(() => page.evaluate(() => document.images[0].complete && document.images[0].naturalWidth > 0), { timeout: 8000 }).toBe(true);
  await page.waitForTimeout(300);
  const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
  const after = await page.evaluate(() => ({ img: document.images[0].getBoundingClientRect().height, below: document.getElementById("below")!.getBoundingClientRect().top }));
  return { before, after, cls };
}

test("with a known size the space is reserved before the image arrives and nothing below moves", async ({ page }) => {
  const r = await run(page, true);
  expect(r.before.complete).toBe(false); // measured while the image is still on its way
  expect(r.before.img).toBeGreaterThan(300); // 700 px wide column at 2:1, minus borders: about 348 px of reserved height
  expect(Math.abs(r.after.below - r.before.below)).toBeLessThan(1);
  expect(r.cls).toBeLessThan(0.001);
});

test("without a known size nothing is reserved and no ratio is assumed (the previous behaviour)", async ({ page }) => {
  const r = await run(page, false);
  expect(r.before.complete).toBe(false);
  expect(r.before.img).toBeLessThan(10); // no box yet: only the border
  expect(r.after.below).toBeGreaterThan(r.before.below + 100); // the text jumps when the image arrives
  expect(r.cls).toBeGreaterThan(0.01);
});
