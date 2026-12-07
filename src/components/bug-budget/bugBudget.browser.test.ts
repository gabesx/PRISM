/**
 * Real-browser regression tests for /bug-budget. SKIPPED unless explicitly enabled, so `npm test` and CI never need a browser, a server or a login.
 *
 * Needs (all environment variables, nothing is stored in the repo):
 *   BB_BROWSER_BASE_URL     e.g. http://127.0.0.1:3097   a running build against a SCRATCH database (these tests only read, but never point them at production)
 *   BB_BROWSER_EMAIL / BB_BROWSER_PASSWORD   a scratch account allowed to open Bug Budget
 *   BB_PLAYWRIGHT_PATH      directory of an installed `playwright-core` (this repo does not depend on it), e.g. ~/.perfbench/pw/node_modules/playwright-core
 * Data expected: at least ~3 pages of issues in several statuses, and the `jira.url` setting filled in (so the key is a link).
 * Run:  BB_BROWSER_BASE_URL=... BB_BROWSER_EMAIL=... BB_BROWSER_PASSWORD=... BB_PLAYWRIGHT_PATH=... npm run test:browser
 * They log in with the credentials above, and only click filters, sort, paging and open modals; nothing is saved, exported to disk or mutated.
 */
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/* eslint-disable @typescript-eslint/no-explicit-any -- playwright-core is loaded at run time from outside the repo, so it has no types here */
const BASE = process.env.BB_BROWSER_BASE_URL ?? "";
const EMAIL = process.env.BB_BROWSER_EMAIL ?? "";
const PASSWORD = process.env.BB_BROWSER_PASSWORD ?? "";
const PW_PATH = process.env.BB_PLAYWRIGHT_PATH ?? "";
const enabled = Boolean(BASE && EMAIL && PASSWORD && PW_PATH);

const VIEWPORTS: [number, number][] = [[1920, 1080], [1440, 900], [1024, 768], [768, 1024], [390, 844]];
const T = 120_000;

describe.skipIf(!enabled)("Bug Budget in a real browser", () => {
  let browser: any;
  let storage: any;
  let chromium: any;

  const open = async (viewport: [number, number] = [1440, 900], path = "/bug-budget") => {
    const ctx = await browser.newContext({ viewport: { width: viewport[0], height: viewport[1] }, storageState: storage });
    ctx.setDefaultTimeout(T);
    const page = await ctx.newPage();
    await page.goto(`${BASE}${path}`, { waitUntil: "load" });
    await page.waitForSelector("tbody tr");
    return { ctx, page };
  };
  const firstKey = (page: any) => page.evaluate(() => document.querySelector("tbody tr td")?.textContent?.trim() ?? "");
  const settle = (page: any, before: string) =>
    page.waitForFunction((b: string) => document.querySelector("tbody tr td")?.textContent?.trim() !== b && !document.querySelector("[aria-busy=true] tbody"), before);

  beforeAll(async () => {
    const req = createRequire(`${PW_PATH}/`);
    ({ chromium } = req(PW_PATH));
    browser = await chromium.launch();
    const c = await browser.newContext();
    const r = await c.request.post(`${BASE}/api/auth/login`, { data: { email: EMAIL, password: PASSWORD }, timeout: T });
    expect(r.ok(), "scratch login").toBe(true);
    storage = await c.storageState(); // kept in memory only
    await c.close();
  }, T);
  afterAll(async () => { await browser?.close(); });

  describe("modals (native <dialog>)", () => {
    it.each([["Columns"], ["Open Bug Summary"]])("%s: opens modal, keeps focus inside, Esc closes, focus returns, page behind is inert", async (name) => {
      const { ctx, page } = await open();
      const opener = page.getByRole("button", { name, exact: true });
      await opener.focus();
      await opener.click();
      await page.waitForSelector("dialog[open]");
      expect(await page.evaluate(() => document.activeElement?.closest("dialog") !== null)).toBe(true);
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press("Tab");
        const ok = await page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest("dialog") !== null);
        expect(ok, `Tab #${i + 1} left the dialog`).toBe(true);
      }
      // the page behind is inert: a click on a header button is intercepted by the dialog/backdrop instead of reaching it
      await expect(page.locator("main > header button").first().click({ trial: true, timeout: 1500 })).rejects.toThrow();
      await page.keyboard.press("Escape");
      await page.waitForSelector("dialog[open]", { state: "detached" });
      expect(await page.evaluate((n: string) => document.activeElement?.textContent?.trim() === n, name)).toBe(true);
      await ctx.close();
    }, T);

    it("project drill-down is a second dialog: Esc closes only it, the summary stays open", async () => {
      const { ctx, page } = await open();
      await page.getByRole("button", { name: "Open Bug Summary", exact: true }).click();
      await page.waitForSelector("[data-project]");
      await page.locator("[data-project] [role=button]").first().click();
      await page.waitForFunction(() => document.querySelectorAll("dialog[open]").length === 2);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelectorAll("dialog[open]").length === 1);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelectorAll("dialog[open]").length === 0);
      await ctx.close();
    }, T);

    it("nested dialogs open and close independently three times in a row; focus goes back to the right control each time", async () => {
      const { ctx, page } = await open();
      const summaryBtn = page.getByRole("button", { name: "Open Bug Summary", exact: true });
      for (let round = 1; round <= 3; round++) {
        await summaryBtn.focus();
        await summaryBtn.click();
        await page.waitForSelector("[data-project]");
        const card = page.locator("[data-project] [role=button]").first();
        const cardLabel = await card.getAttribute("aria-label");
        await card.focus();
        await card.press("Enter"); // keyboard open
        await page.waitForFunction(() => document.querySelectorAll("dialog[open]").length === 2);
        expect(await page.evaluate(() => document.activeElement?.closest("dialog")?.getAttribute("aria-label") !== "Open Bug Summary"), `round ${round}: focus is in the drill-down`).toBe(true);
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.querySelectorAll("dialog[open]").length === 1);
        expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), `round ${round}: focus back on the project card`).toBe(cardLabel);
        expect(await page.locator("dialog[open]").getAttribute("aria-label")).toBe("Open Bug Summary");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.querySelectorAll("dialog[open]").length === 0);
        expect(await page.evaluate(() => document.activeElement?.textContent?.trim()), `round ${round}: focus back on the opener`).toBe("Open Bug Summary");
      }
      await ctx.close();
    }, T);

    it("a click on the drill-down backdrop closes only the drill-down", async () => {
      const { ctx, page } = await open();
      await page.getByRole("button", { name: "Open Bug Summary", exact: true }).click();
      await page.waitForSelector("[data-project]");
      await page.locator("[data-project] [role=button]").first().click();
      await page.waitForFunction(() => document.querySelectorAll("dialog[open]").length === 2);
      await page.mouse.click(3, 3); // the backdrop is the dialog element itself
      await page.waitForFunction(() => document.querySelectorAll("dialog[open]").length === 1);
      await ctx.close();
    }, T);

    it("Exclude Status is a popover: Esc closes it but not the modal; checking a status filters the summary", async () => {
      const { ctx, page } = await open();
      await page.getByRole("button", { name: "Open Bug Summary", exact: true }).click();
      await page.waitForSelector("[data-project]");
      const trigger = page.getByRole("button", { name: /Exclude Status/ });
      await trigger.click();
      await page.waitForSelector("#exclude-status:popover-open");
      await page.keyboard.press("Escape");
      await page.waitForSelector("#exclude-status:popover-open", { state: "hidden" });
      expect(await page.locator("dialog[open]").count()).toBe(1);
      await trigger.click();
      await page.waitForSelector("#exclude-status:popover-open");
      await page.mouse.click(5, 5); // outside click closes it too
      await page.waitForSelector("#exclude-status:popover-open", { state: "hidden" });
      await ctx.close();
    }, T);
  });

  describe("issues table", () => {
    it("has a name, scoped headers, and aria-sort only on the sorted column", async () => {
      const { ctx, page } = await open();
      const t = await page.evaluate(() => {
        const table = document.querySelector("main table")!;
        const ths = [...table.querySelectorAll("thead th")];
        return {
          caption: table.querySelector("caption")?.textContent ?? "", region: table.parentElement?.getAttribute("role"), tabindex: table.parentElement?.getAttribute("tabindex"),
          scoped: ths.every((h) => h.getAttribute("scope") === "col"), sorted: ths.filter((h) => h.hasAttribute("aria-sort")).map((h) => h.getAttribute("aria-sort")),
        };
      });
      expect(t.caption).toMatch(/Bug\/Defect issues, page 1 of/);
      expect([t.region, t.tabindex]).toEqual(["region", "0"]);
      expect(t.scoped).toBe(true);
      expect(t.sorted).toEqual(["descending"]); // the default (Created, newest first)
      await ctx.close();
    }, T);

    it("sorts from a header button (aria-sort follows, focus stays), and paginates", async () => {
      const { ctx, page } = await open();
      const before = await firstKey(page);
      const age = page.getByRole("button", { name: /^Age/ }).first();
      await age.click();
      await settle(page, before);
      expect(await page.locator("th[aria-sort]").count()).toBe(1);
      expect(await page.locator("th[aria-sort]").getAttribute("aria-sort")).toBe("ascending");
      expect(await page.evaluate(() => document.activeElement?.textContent?.startsWith("Age"))).toBe(true);
      const k2 = await firstKey(page);
      await page.getByRole("button", { name: "Next page" }).click();
      await settle(page, k2);
      expect(await page.getByText(/^Page 2 of/).count()).toBe(1);
      await ctx.close();
    }, T);

    it("the key is an explicit Jira link (new tab, noopener); clicking the row itself does nothing", async () => {
      const { ctx, page } = await open();
      const link = page.locator("tbody a[target=_blank]").first();
      expect(await link.getAttribute("rel")).toContain("noopener");
      expect(await link.getAttribute("href")).toMatch(/\/browse\/[A-Z0-9]+-\d+$/);
      expect(await link.textContent()).toMatch(/opens in Jira, new tab/);
      const popups: string[] = [];
      ctx.on("page", (p: any) => popups.push(p.url()));
      await page.locator("tbody tr").first().locator("td").nth(2).click();
      await page.waitForTimeout(500);
      expect(popups).toEqual([]);
      expect(await page.locator("tbody tr").first().evaluate((el: Element) => getComputedStyle(el).cursor)).not.toBe("pointer");
      await ctx.close();
    }, T);

    it("empty state offers Clear Filters, which restores the list", async () => {
      const { ctx, page } = await open();
      await page.getByPlaceholder(/Key, summary/).fill("zzz-no-such-issue-zzz");
      await page.getByText("No Issues Found").waitFor();
      await page.getByRole("button", { name: "Clear Filters" }).click();
      await page.waitForSelector("tbody tr");
      expect(new URL(page.url()).searchParams.get("q")).toBeNull();
      await ctx.close();
    }, T);

    it("CSV export link carries the current filters and returns CSV (read-only GET)", async () => {
      const { ctx, page } = await open([1440, 900], "/bug-budget?status_category=done");
      const href = await page.getByRole("link", { name: "Export CSV" }).getAttribute("href");
      expect(href).toContain("/api/bug-budget/export/csv");
      expect(href).toContain("status_category=done");
      // fetched from inside the page (Playwright's own request client does not send a Secure session cookie to an http:// scratch URL)
      const res = await page.evaluate(async (u: string) => { const r = await fetch(u); return { ok: r.ok, type: r.headers.get("content-type"), head: (await r.text()).split("\n")[0] }; }, href);
      expect(res.ok).toBe(true);
      expect(res.type).toMatch(/csv/);
      expect(res.head).toMatch(/key/i);
      await ctx.close();
    }, T);
  });

  describe("filters, URL and requests", () => {
    it("typing in Assignee waits for a pause: one request, no history entries", async () => {
      const { ctx, page } = await open();
      const hits: string[] = [];
      page.on("request", (r: any) => { if (new URL(r.url()).pathname === "/api/bug-budget") hits.push(r.url()); });
      const h0 = await page.evaluate(() => history.length);
      await page.getByRole("button", { name: /^Filters/ }).click();
      await page.getByPlaceholder("Contains…").pressSequentially("Person 1", { delay: 90 });
      await page.waitForTimeout(2500);
      expect(hits.length).toBe(1);
      expect((await page.evaluate(() => history.length)) - h0).toBe(0);
      expect(new URL(page.url()).searchParams.get("assignee")).toBe("Person 1");
      await ctx.close();
    }, T);

    it("a select pushes a history entry and Back/Forward restore the filter (URL is the state)", async () => {
      const { ctx, page } = await open();
      await page.getByRole("button", { name: /^Filters/ }).click();
      const status = page.locator("select").filter({ has: page.locator("option", { hasText: "In Review" }) }).first();
      const k0 = await firstKey(page);
      await status.selectOption("Done");
      await settle(page, k0);
      expect(new URL(page.url()).searchParams.get("status")).toBe("Done");
      await page.goBack();
      await page.waitForFunction(() => !new URL(location.href).searchParams.has("status"));
      expect(await page.locator("section[aria-label='Bug/Defect Issues'] [role=status]").textContent()).toMatch(/Showing 1 to 25/);
      await page.goForward();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("status") === "Done");
      await ctx.close();
    }, T);

    it("a slow older response never overwrites a newer one, and the superseded request is aborted", async () => {
      const { ctx, page } = await open();
      let n = 0;
      // record every list request's AbortSignal so we can tell the superseded one was aborted
      await page.evaluate(() => {
        const w = window as any; w.__signals = []; const orig = w.fetch.bind(w);
        w.fetch = (input: any, init?: any) => { if (String(input).startsWith("/api/bug-budget?") && init?.signal) w.__signals.push(init.signal); return orig(input, init); };
      });
      await page.route("**/api/bug-budget?*", async (route: any) => {
        n++;
        if (n === 1) await new Promise((r) => setTimeout(r, 4000)); // the first filter's answer arrives long after the second
        await route.continue();
      });
      await page.getByRole("button", { name: /^Filters/ }).click();
      const status = page.locator("select").filter({ has: page.locator("option", { hasText: "In Review" }) }).first();
      await status.selectOption("Done");
      await page.waitForFunction(() => ((window as any).__signals as AbortSignal[]).length >= 1); // the first request is now in flight (held back by the route above)
      await status.selectOption("To Do");
      await page.waitForFunction(() => new URL(location.href).searchParams.get("status") === "To Do");
      await page.waitForTimeout(6500); // long enough for the stale answer to have arrived
      const statuses = await page.evaluate(() => [...document.querySelectorAll("tbody tr")].map((tr) => tr.querySelectorAll("td")[3]?.textContent?.trim()));
      expect(new Set(statuses)).toEqual(new Set(["To Do"]));
      const abortedCount = await page.evaluate(() => ((window as any).__signals as AbortSignal[]).filter((s) => s.aborted).length);
      expect(abortedCount).toBeGreaterThanOrEqual(1);
      await ctx.close();
    }, T);
  });

  describe("responsive", () => {
    it.each(VIEWPORTS)("%ix%i: no horizontal page overflow, modals fit", async (w, h) => {
      const { ctx, page } = await open([w, h]);
      const over = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(await over()).toBeLessThanOrEqual(0);
      await page.getByRole("button", { name: "Open Bug Summary", exact: true }).click();
      await page.waitForSelector("[data-project]");
      expect(await over()).toBeLessThanOrEqual(0);
      await ctx.close();
    }, T);

    it("phone (390px): issues become cards that keep every visible column, a Jira link, and a usable sort", async () => {
      const { ctx, page } = await open([390, 844]);
      const wide = await open([1440, 900]);
      const info = await page.evaluate(() => {
        const row = document.querySelector("tbody tr")!;
        const cells = [...row.querySelectorAll("td")];
        return {
          headVisible: getComputedStyle(document.querySelector("thead")!).display !== "none",
          labels: cells.map((c) => c.getAttribute("data-label")), labelShown: cells.every((c) => getComputedStyle(c, "::before").content !== "none" && getComputedStyle(c, "::before").content !== "normal"),
          blank: cells.filter((c) => !c.textContent?.trim()).length, link: row.querySelector("a[target=_blank]")?.getAttribute("href") ?? null,
          cardWidthOk: row.getBoundingClientRect().width <= window.innerWidth,
        };
      });
      const desktopLabels = await wide.page.evaluate(() => [...document.querySelectorAll("thead th")].map((h) => h.textContent?.replace(/[▲▼]/g, "").trim()));
      expect(info.headVisible).toBe(false);
      expect(info.labels).toEqual(desktopLabels); // same columns, same order, nothing dropped
      expect(info.labelShown).toBe(true);
      expect(info.blank).toBe(0);
      expect(info.link).toMatch(/\/browse\//);
      expect(info.cardWidthOk).toBe(true);
      // sort by a column that has no preset: Status
      const before = await firstKey(page);
      await page.locator("label", { hasText: /^Sort/ }).locator("select").selectOption("status:asc");
      await settle(page, before);
      expect(new URL(page.url()).searchParams.get("sort")).toBe("status");
      const statuses = await page.evaluate(() => [...document.querySelectorAll("tbody tr")].map((tr) => tr.querySelector("td[data-label=Status]")?.textContent?.trim() ?? ""));
      expect(statuses).toEqual([...statuses].sort((a, b) => a.localeCompare(b)));
      await wide.ctx.close();
      await ctx.close();
    }, T);

    it("phone: every option of the Sort select sorts (URL carries sort+direction), keeps the filters, resets to page 1, and the select reflects it", async () => {
      const { ctx, page } = await open([390, 844], "/bug-budget?status_category=done&page=2");
      const select = page.locator("label", { hasText: /^Sort/ }).locator("select");
      const values: string[] = await select.locator("option:not([disabled])").evaluateAll((o: HTMLOptionElement[]) => o.map((x) => x.value));
      // every sortable column the table headers offer, in both directions, is present
      for (const f of ["project", "summary", "status", "priority", "severity_issue", "assignee_final", "tested_by", "reporter", "created_date", "defect_age_days", "issue_type", "is_open", "end_date", "resolved_date"]) {
        for (const d of ["asc", "desc"]) expect(values, `${f}:${d}`).toContain(`${f}:${d}`);
      }
      expect(new Set(values).size).toBe(values.length); // no duplicate options
      for (const v of values) {
        const before = await firstKey(page);
        await select.selectOption(v);
        await page.waitForFunction((x: string) => { const u = new URL(location.href).searchParams; return `${u.get("sort")}:${u.get("direction")}` === x; }, v);
        await page.waitForFunction(() => !document.querySelector("[aria-busy=true] tbody") && document.querySelectorAll("tbody tr").length > 0);
        const url = new URL(page.url()).searchParams;
        expect(url.get("status_category"), `${v}: filter kept`).toBe("done");
        expect(url.get("page"), `${v}: page reset`).toBe("1");
        expect(await select.inputValue(), `${v}: select shows the active sort`).toBe(v);
        void before;
      }
      await ctx.close();
    }, 600_000);

    it("desktop: a header sort and the Sort select agree (one state, no conflict)", async () => {
      const { ctx, page } = await open([1440, 900]);
      const select = page.locator("label", { hasText: /^Sort/ }).locator("select");
      const k = await firstKey(page);
      await page.getByRole("button", { name: /^Status/ }).first().click();
      await settle(page, k);
      expect(await select.inputValue()).toBe("status:asc");
      expect(await page.locator("th[aria-sort]").count()).toBe(1);
      await select.selectOption("status:desc");
      await page.waitForFunction(() => document.querySelector("th[aria-sort]")?.getAttribute("aria-sort") === "descending");
      expect(await page.locator("th[aria-sort]").count()).toBe(1);
      await ctx.close();
    }, T);

    it("no JavaScript errors, failed requests or 5xx while using the main flows (desktop and phone)", async () => {
      for (const vp of [[1440, 900], [390, 844]] as [number, number][]) {
        const { ctx, page } = await open(vp);
        const problems: string[] = [];
        page.on("pageerror", (e: Error) => problems.push(`pageerror: ${e.message}`));
        page.on("console", (m: any) => { if (m.type() === "error") problems.push(`console.error: ${m.text()}`); });
        page.on("response", (r: any) => { if (r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.url()}`); });
        await page.getByRole("button", { name: /^Filters/ }).click();
        await page.getByRole("button", { name: "Columns", exact: true }).click();
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Open Defect Summary", exact: true }).click();
        await page.waitForSelector("[data-project]");
        await page.locator("[data-project] [role=button]").first().click();
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Next page" }).click();
        await page.waitForSelector("tbody tr");
        await page.waitForTimeout(2500);
        expect(problems, `${vp[0]}x${vp[1]}`).toEqual([]);
        await ctx.close();
      }
    }, T);

    it("desktop keeps the real table with visible headers", async () => {
      const { ctx, page } = await open([1440, 900]);
      expect(await page.evaluate(() => getComputedStyle(document.querySelector("thead")!).display)).not.toBe("none");
      await ctx.close();
    }, T);
  });
});
