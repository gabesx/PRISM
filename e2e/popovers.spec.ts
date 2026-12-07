import { expect, test, type Page } from "@playwright/test";

// The sidebar's two popovers (notifications, GitHub account) must sit above everything and be fully visible: not clipped by the sidebar or the page,
// not covered by the content, inside the window on every side. axe cannot see this, so it is measured: the panel's rectangle against the window, and
// what the browser says is on top at its corners and centre.
const LAYOUTS = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, collapsed: false },
  { name: "collapsed sidebar", viewport: { width: 1280, height: 800 }, collapsed: true },
  { name: "phone width", viewport: { width: 375, height: 700 }, collapsed: false },
  { name: "short window", viewport: { width: 1280, height: 420 }, collapsed: false },
] as const;
const POPOVERS = [
  { name: "GitHub account", button: /: GitHub account$/ },
  { name: "Notifications", button: /^Notifications/ },
] as const;

async function topmostCheck(page: Page, label: string) {
  return page.evaluate((l) => {
    const p = document.querySelector(`[role="region"][aria-label="${l}"]`) as HTMLElement | null;
    if (!p) return { error: "panel not found" };
    const r = p.getBoundingClientRect();
    const pts = [[r.left + 6, r.top + 6], [r.right - 6, r.top + 6], [r.left + 6, r.bottom - 6], [r.right - 6, r.bottom - 6], [r.left + r.width / 2, r.top + r.height / 2]];
    const covered = pts.filter(([x, y]) => { const e = document.elementFromPoint(x, y); return !e || !p.contains(e); }).length;
    return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight, covered, parentIsBody: p.parentElement === document.body, scrollable: p.scrollHeight > p.clientHeight + 1 };
  }, label);
}

for (const L of LAYOUTS) {
  for (const P of POPOVERS) {
    test(`${P.name} popover is on top and fully visible: ${L.name}`, async ({ page }) => {
      await page.setViewportSize(L.viewport);
      if (L.collapsed) await page.addInitScript(() => localStorage.setItem("prism-sidebar", JSON.stringify({ w: 260, c: true })));
      await page.goto("/prism");
      await page.getByRole("button", { name: P.button }).click();
      await expect(page.getByRole("region", { name: P.name })).toBeVisible();
      await expect(page.getByRole("region", { name: P.name })).toContainText(/\S/);
      const m = await topmostCheck(page, P.name);
      expect(m, JSON.stringify(m)).not.toHaveProperty("error");
      const r = m as Exclude<typeof m, { error: string }>;
      expect(r.parentIsBody, "portalled to <body>, outside every clipping or stacking ancestor").toBe(true);
      expect(r.left, "left edge in window").toBeGreaterThanOrEqual(0);
      expect(r.top, "top edge in window").toBeGreaterThanOrEqual(0);
      expect(r.right, "right edge in window").toBeLessThanOrEqual(r.vw);
      expect(r.bottom, "bottom edge in window").toBeLessThanOrEqual(r.vh);
      expect(r.covered, "points of the panel with something else on top").toBe(0);
    });
  }
}

test("the GitHub popover closes with Escape and by clicking elsewhere, and its buttons still work from the portal", async ({ page }) => {
  await page.goto("/prism");
  const button = page.getByRole("button", { name: /: GitHub account$/ });
  await button.click();
  await expect(page.getByRole("region", { name: "GitHub account" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "GitHub account" })).toBeHidden();
  await button.click();
  await page.getByRole("region", { name: "GitHub account" }).getByRole("heading", { name: "GitHub" }).click(); // inside the panel: stays open
  await expect(page.getByRole("region", { name: "GitHub account" })).toBeVisible();
  await page.locator("#main-content").click({ position: { x: 5, y: 5 } }); // outside: closes
  await expect(page.getByRole("region", { name: "GitHub account" })).toBeHidden();
});
