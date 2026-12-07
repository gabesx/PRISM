import { expect, test, type Page } from "@playwright/test";

// DARK-01: three choices, System / Light / Dark, saved in localStorage "prism-theme" (System = nothing saved, the OS decides).
// The inline script in <head> (app/layout.tsx) applies it before the body exists. The control cycles System (nothing saved), Light, Dark.

/** Records, at the moment <body> first appears in the parsed document, whether <html> already has the dark class. */
async function watchFirstBody(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __darkAtBody?: boolean };
    new MutationObserver((_m, o) => {
      if (document.body) {
        w.__darkAtBody = document.documentElement.classList.contains("dark");
        o.disconnect();
      }
    }).observe(document, { childList: true, subtree: true });
  });
}
const darkAtBody = (page: Page) => page.evaluate(() => (window as unknown as { __darkAtBody?: boolean }).__darkAtBody);
const scheme = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);

test("with nothing saved, the OS preference decides, before the body is painted", async ({ page }) => {
  for (const os of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme: os });
    await watchFirstBody(page);
    await page.goto("/prism");
    expect(await darkAtBody(page), `OS ${os}`).toBe(os === "dark");
    expect(await scheme(page)).toBe(os);
  }
});

test("a saved choice wins over the OS preference, in both directions", async ({ page }) => {
  for (const [saved, os] of [["light", "dark"], ["dark", "light"]] as const) {
    await page.emulateMedia({ colorScheme: os });
    await page.addInitScript((s) => localStorage.setItem("prism-theme", s), saved);
    await watchFirstBody(page);
    await page.goto("/prism");
    expect(await darkAtBody(page), `saved ${saved}, OS ${os}`).toBe(saved === "dark");
    expect(await scheme(page)).toBe(saved);
  }
});

const control = (page: Page) => page.getByRole("button", { name: /^Theme: / });

test("the control cycles System, Light, Dark; the choice and color-scheme follow, and it survives a reload", async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/prism");
  await expect(control(page)).toHaveAccessibleName("Theme: System. Switch to Light");
  expect(await scheme(page)).toBe("light");
  await control(page).click(); // System -> Light
  await expect(control(page)).toHaveAccessibleName("Theme: Light. Switch to Dark");
  expect(await page.evaluate(() => localStorage.getItem("prism-theme"))).toBe("light");
  await control(page).click(); // Light -> Dark
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(await scheme(page)).toBe("dark");
  expect(await page.evaluate(() => localStorage.getItem("prism-theme"))).toBe("dark");
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(control(page)).toHaveAccessibleName("Theme: Dark. Switch to System"); // the saved choice is shown after hydration
  await page.goto("/settings"); // another page of the same app
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect((await context.cookies()).length).toBe(0); // stored in the browser only, never a cookie
});

test("System removes the saved choice and follows the OS, also live while the page is open", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => { if (!sessionStorage.getItem("seeded")) { localStorage.setItem("prism-theme", "dark"); sessionStorage.setItem("seeded", "1"); } });
  await page.goto("/prism");
  await expect(control(page)).toHaveAccessibleName("Theme: Dark. Switch to System");
  await control(page).click(); // Dark -> System
  expect(await page.evaluate(() => localStorage.getItem("prism-theme"))).toBeNull();
  await expect(page.locator("html")).not.toHaveClass(/dark/); // OS is light
  await page.emulateMedia({ colorScheme: "dark" }); // the OS changes while the page is open
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await control(page).click(); // System -> Light: no longer follows the OS
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("the page declares both schemes before CSS loads", async ({ page }) => {
  await page.goto("/prism");
  await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute("content", "light dark");
});
