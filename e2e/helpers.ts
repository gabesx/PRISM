import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

const AXE = readFileSync(join(process.cwd(), "node_modules/axe-core/axe.min.js"), "utf8");

type AxeResult = { id: string; impact: string | null; help: string; nodes: { target: string[]; failureSummary?: string }[] };
declare global {
  var axe: { run: (ctx: Document, opts: object) => Promise<{ violations: AxeResult[] }> };
}

/** Runs axe-core on the page as it is now. `page.evaluate` is not subject to the page's CSP, so the policy under test is left alone. */
export async function axeViolations(page: Page, tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]) {
  await page.evaluate(AXE);
  const r = await page.evaluate((t) => globalThis.axe.run(document, { runOnly: { type: "tag", values: t } }), tags);
  return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

export async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((t) => document.documentElement.classList.toggle("dark", t === "dark"), theme);
  // Colours transition after the switch; measuring contrast mid-transition reports colours nobody sees.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
}

/** The pages the tests visit, with the title each must have. The pull request is found through the list, never by an id the seed cannot promise. */
export const TITLES = { list: "Pull Request List · PRISM", settings: "Settings · PRISM" };

export async function openSeededPullRequest(page: Page) {
  await page.goto("/prism");
  await page.getByRole("link", { name: /Add the widget/ }).first().click();
  await expect(page).toHaveURL(/\/prism\/pull-requests\/\d+/);
}
