import { expect, test } from "@playwright/test";
import { axeViolations, openSeededPullRequest, setTheme, TITLES } from "./helpers";

// The seed (e2e/seed.ts) holds one onboarded repository with an open pull request "Add the widget" and a merged one "Fix the gadget".

test.describe("page titles", () => {
  test("the list and settings have their own titles", async ({ page }) => {
    await page.goto("/prism");
    await expect(page).toHaveTitle(TITLES.list);
    await page.goto("/settings");
    await expect(page).toHaveTitle(TITLES.settings);
  });
  test("every pull request tab names its tab and the pull request", async ({ page }) => {
    await openSeededPullRequest(page);
    const base = new URL(page.url()).pathname.replace(/\/(summary|files|commits|checks)?$/, "");
    await expect(page).toHaveTitle(/^Conversation · #1 Add the widget/);
    for (const [tab, name] of [["summary", "Summary"], ["files", "Files changed"], ["commits", "Commits"], ["checks", "Checks"]] as const) {
      await page.goto(`${base}/${tab}`);
      await expect(page, tab).toHaveTitle(new RegExp(`^${name} · #1 Add the widget`));
    }
  });
});

test.describe("accessibility (axe-core, WCAG 2.0 to 2.2 A/AA)", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`the list, a pull request and settings have no violations in ${theme} mode`, async ({ page }) => {
      for (const url of ["/prism", "/settings"]) {
        await page.goto(url);
        await setTheme(page, theme);
        expect(await axeViolations(page), `${url} (${theme})`).toEqual([]);
      }
      await openSeededPullRequest(page);
      const base = new URL(page.url()).pathname.replace(/\/(summary|files|commits|checks)?$/, "");
      for (const tab of ["", "/summary", "/files", "/commits", "/checks"]) {
        if (tab) await page.goto(base + tab);
        await setTheme(page, theme);
        expect(await axeViolations(page), `pull request${tab} (${theme})`).toEqual([]);
      }
    });
  }
});

test.describe("keyboard", () => {
  test("the first Tab stop is the skip link; Enter moves focus to the main region and the next Tab reaches the first link in it", async ({ page }) => {
    await page.goto("/prism");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();
    await expect(page.locator("#main-content").getByRole("link").first()).toBeVisible(); // the list is streamed in; wait until there is something to reach
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.querySelector("#main-content")!.contains(document.activeElement))).toBe(true);
  });
  test("every control reachable by Tab shows a focus indicator", async ({ page }) => {
    await page.goto("/prism");
    await expect(page.locator("#main-content").getByRole("link").first()).toBeVisible();
    const missing: string[] = [];
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      const s = await page.evaluate(() => {
        const e = document.activeElement as HTMLElement;
        if (!e || e === document.body) return null;
        // The sidebar resizer (role=separator) draws its indicator on a child line; it is checked on its own below.
        if (e.getAttribute("role") === "separator") return null;
        const c = getComputedStyle(e);
        const has = (c.outlineStyle !== "none" && parseFloat(c.outlineWidth) > 0) || c.boxShadow !== "none";
        return { name: `${e.tagName.toLowerCase()} ${(e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 30)}`, has };
      });
      if (s && !s.has) missing.push(s.name);
    }
    expect(missing).toEqual([]);
  });
  test("in forced-colors mode (emulated) a focused control still gets a visible outline", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    await page.goto("/prism");
    await expect(page.locator("#main-content").getByRole("link").first()).toBeVisible();
    await page.keyboard.press("Tab"); // skip link
    await page.keyboard.press("Tab"); // first control in the sidebar, which hides its own outline and draws a box-shadow ring (removed in forced colors)
    const o = await page.evaluate(() => {
      const c = getComputedStyle(document.activeElement as HTMLElement);
      return { style: c.outlineStyle, width: parseFloat(c.outlineWidth) };
    });
    expect(o.style).toBe("solid");
    expect(o.width).toBeGreaterThanOrEqual(2);
  });
  test("the sidebar resizer shows an indicator when focused and moves with the arrow keys", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/prism");
    const sep = page.getByRole("separator", { name: "Resize the sidebar" });
    await page.keyboard.press("Tab"); // skip link
    await sep.focus();
    await page.keyboard.press("Tab"); // leave, then come back with the keyboard so :focus-visible applies
    await page.keyboard.press("Shift+Tab");
    await expect(sep).toBeFocused();
    expect(await sep.locator("span").evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
    const before = Number(await sep.getAttribute("aria-valuenow"));
    await page.keyboard.press("ArrowRight");
    expect(Number(await sep.getAttribute("aria-valuenow"))).toBeGreaterThan(before);
  });
  test("Escape closes the notifications panel and returns focus to its button", async ({ page }) => {
    await page.goto("/prism");
    const bell = page.getByRole("button", { name: /^Notifications/ });
    await bell.focus();
    await page.keyboard.press("Enter");
    await expect(bell).toHaveAttribute("aria-expanded", "true");
    const panel = page.getByRole("region", { name: "Notifications" });
    await expect(panel).toBeFocused(); // the panel sits at the end of <body>: without this a keyboard user would tab through the whole page to reach it
    await page.keyboard.press("Tab");
    await expect(panel.getByRole("button", { name: "Mark all as read" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(bell).toHaveAttribute("aria-expanded", "false");
    await expect(bell).toBeFocused();
  });
  test("tabbing out of either end of the notifications panel closes it and returns to its button", async ({ page }) => {
    await page.goto("/prism");
    const bell = page.getByRole("button", { name: /^Notifications/ });
    const panel = page.getByRole("region", { name: "Notifications" });
    await bell.focus();
    await page.keyboard.press("Enter");
    await expect(panel).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(panel).toBeHidden();
    await expect(bell).toBeFocused();
    await page.keyboard.press("Enter");
    await panel.getByRole("link").last().focus();
    await page.keyboard.press("Tab");
    await expect(panel).toBeHidden();
    await expect(bell).toBeFocused();
  });
});

test.describe("layout and missing pages", () => {
  test("on a phone, a short page does not stretch the sidebar", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 900 });
    await page.goto("/prism/pull-requests/999999999"); // the not-found page is short
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    const spare = await page.locator("aside.app-sidebar").evaluate((a) => a.getBoundingClientRect().bottom - a.querySelector("nav")!.getBoundingClientRect().bottom);
    expect(spare).toBeLessThan(40); // its own padding, no more
  });
  test("a pull request that does not exist is answered beside the sidebar, an unknown address without it", async ({ page }) => {
    await page.goto("/prism/pull-requests/999999999");
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "PRISM" })).toBeVisible();
    await page.goto("/no-such-page");
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "PRISM" })).toHaveCount(0);
  });
});

test.describe("accessible names", () => {
  test("every button, link and form control on the list and a pull request has a name", async ({ page }) => {
    for (const open of [async () => page.goto("/prism"), () => openSeededPullRequest(page)]) {
      await open();
      const unnamed = await page.evaluate(() => {
        const out: string[] = [];
        for (const e of document.querySelectorAll<HTMLElement>("button, a[href], input:not([type=hidden]), select, textarea, [role=button]")) {
          const name = e.getAttribute("aria-label") || e.getAttribute("aria-labelledby") || (e as HTMLInputElement).labels?.[0]?.textContent || e.textContent || e.getAttribute("title") || e.getAttribute("placeholder");
          if (!name || !name.trim()) out.push(e.outerHTML.slice(0, 100));
        }
        return out;
      });
      expect(unnamed).toEqual([]);
    }
  });
  test("the menu buttons do not claim a menu they do not implement (no aria-haspopup=true)", async ({ page }) => {
    await page.goto("/prism");
    expect(await page.locator('[aria-haspopup="true"]').count()).toBe(0);
  });
});
