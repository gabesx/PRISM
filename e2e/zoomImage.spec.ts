import { build } from "esbuild";
import { expect, test, type Page } from "@playwright/test";

// The image overlay only appears inside GitHub documents, which come from the GitHub API and cannot be reproduced from the seeded database.
// So the REAL component is bundled and mounted on a bare page: this checks the browser behaviour of the overlay (native modal <dialog>),
// not its styling. (esbuild is already in node_modules, as a dependency of tsx and Vite.)
const PX = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='40' height='30'><rect width='40' height='30' fill='red'/></svg>";
let bundle = "";

test.beforeAll(async () => {
  const r = await build({
    stdin: {
      contents: `import { createRoot } from "react-dom/client"; import ZoomImage from "@/components/prism/docs/ZoomImage";
        createRoot(document.getElementById("root")!).render(<div><button id="before">before</button>
        <ZoomImage src="${PX}" alt="" name="diagram.png" /><ZoomImage src="${PX}" alt="Architecture diagram" /><ZoomImage src="${PX}" alt="" />
        <button id="after">after</button></div>);`,
      loader: "tsx", resolveDir: process.cwd(), sourcefile: "entry.tsx",
    },
    bundle: true, format: "iife", jsx: "automatic", tsconfig: "tsconfig.json", write: false, define: { "process.env.NODE_ENV": '"production"' },
  });
  bundle = r.outputFiles[0].text;
});

async function mount(page: Page) {
  await page.setContent('<!doctype html><html lang="en"><head><title>t</title></head><body><div id="root"></div></body></html>');
  await page.evaluate((js) => (0, eval)(js), bundle);
  await expect(page.getByRole("button", { name: "Enlarge: Architecture diagram" })).toBeVisible();
}

test.describe("image overlay (native dialog)", () => {
  test("the enlarge buttons are named from the alt text, then the file name, then a fallback", async ({ page }) => {
    await mount(page);
    await expect(page.getByRole("button", { name: "Enlarge: diagram.png" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Enlarge: Architecture diagram" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Enlarge: image" })).toBeVisible();
  });
  test("opens as a modal dialog with focus on Close, keeps focus inside, closes on Escape and returns focus to the trigger", async ({ page }) => {
    await mount(page);
    const trigger = page.getByRole("button", { name: "Enlarge: Architecture diagram" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await page.evaluate(() => document.querySelector("dialog")!.matches(":modal"))).toBe(true);
    await expect(dialog.getByRole("button", { name: /close/i })).toBeFocused();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.querySelector("dialog")!.contains(document.activeElement) || document.activeElement === document.body), `tab ${i}`).toBe(true);
    }
    expect(await page.evaluate(() => (document.activeElement as HTMLElement)?.id)).not.toMatch(/before|after/); // never reaches the page behind
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });
  test("the page behind is inert while the dialog is open, and the zoom keys work", async ({ page }) => {
    await mount(page);
    await page.getByRole("button", { name: "Enlarge: Architecture diagram" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "before" }).click({ trial: true, timeout: 1500 }).then(() => { throw new Error("the page behind should not receive clicks"); }, () => undefined);
    const img = page.getByRole("dialog").getByRole("img");
    const w0 = (await img.boundingBox())!.width;
    await page.keyboard.press("+");
    expect((await img.boundingBox())!.width).toBeGreaterThan(w0);
    await page.keyboard.press("0");
    expect((await img.boundingBox())!.width).toBeCloseTo(w0, 0);
  });
});
