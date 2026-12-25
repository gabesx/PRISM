import { expect, test, type Page } from "@playwright/test";
import { axeViolations, openSeededPullRequest, setTheme } from "./helpers";

// The features around the lists: notifications, quick switcher, saved views, insights, sync operations, threads. The seed is shared and the tests may run
// twice (a retry), so each one leaves the data as it found it, or does something that can be done again. The names below are the ones in e2e/seed.ts; that file
// is not imported, because importing it would run it.
const PINNED = "Enhancements";
const OTHERS_VIEW = "Zed only";
const ZED = { "x-forwarded-email": "zed.reviewer@example.test", "x-forwarded-user": "Zed Reviewer" };
const switcher = (page: Page) => page.getByRole("dialog", { name: "Quick switcher" });
const field = (page: Page) => switcher(page).getByRole("combobox");
const sidebar = (page: Page) => page.getByRole("navigation", { name: "PRISM" });
/** The page has hydrated: the bell has its count, which only a client request can bring. */
const ready = (page: Page) => expect(page.getByRole("button", { name: /^Notifications, \d+ unread/ })).toBeVisible();

for (const theme of ["light", "dark"] as const) {
  test(`the new pages and the open quick switcher have no accessibility violations in ${theme} mode`, async ({ page }) => {
    for (const url of ["/prism/notifications", "/prism/notifications?filter=unread", "/prism/insights", "/settings?tab=users", "/settings?tab=sidebar", "/settings?tab=activity"]) {
      await page.goto(url);
      await ready(page);
      if (url.endsWith("activity")) await expect(page.getByRole("list", { name: "Activity" })).toBeVisible();
      await setTheme(page, theme);
      expect(await axeViolations(page), `${url} (${theme})`).toEqual([]);
    }
    await page.goto("/settings");
    await expect(page.getByRole("table", { name: "Recent synchronisation runs" })).toBeVisible();
    await setTheme(page, theme);
    expect(await axeViolations(page), `/settings with its runs (${theme})`).toEqual([]);
    await page.goto("/prism");
    await ready(page);
    await page.getByText(/^Saved views \(\d+\)$/).click();
    await page.getByText("Search help", { exact: true }).click();
    await setTheme(page, theme);
    expect(await axeViolations(page), `the list with its sections open (${theme})`).toEqual([]);
    await page.getByRole("button", { name: "Quick switcher" }).click();
    await field(page).fill("1");
    await expect(switcher(page).getByRole("option", { name: /Add the widget/ })).toBeVisible();
    await setTheme(page, theme);
    expect(await axeViolations(page), `quick switcher (${theme})`).toEqual([]);
  });
}

test.describe("notifications", () => {
  test("the bell leads to the page, which has pages and an unread filter in its address", async ({ page }) => {
    await page.goto("/prism");
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await page.getByRole("link", { name: "See all notifications" }).click();
    await expect(page).toHaveURL(/\/prism\/notifications$/);
    await expect(page).toHaveTitle("Notifications · PRISM");
    const list = page.getByRole("region", { name: "Notifications" });
    await expect(list.getByRole("listitem")).toHaveCount(25);
    await list.getByRole("link", { name: "Next" }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(list.getByRole("listitem")).toHaveCount(5);
    await list.getByRole("link", { name: /^Unread \d/ }).click();
    await expect(page).toHaveURL(/filter=unread$/);
    await expect(list.getByRole("link", { name: /^Unread \d/ })).toHaveAttribute("aria-current", "page");
  });
  test("marking one as read lowers the bell's count and moves the focus to the next one", async ({ page }) => {
    await page.goto("/prism/notifications?filter=unread");
    await ready(page);
    const bell = page.getByRole("button", { name: /^Notifications, \d+ unread/ });
    const before = Number((await bell.getAttribute("aria-label"))!.match(/\d+/)![0]);
    await page.getByRole("button", { name: /^Mark as read/ }).first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: `Notifications, ${before - 1} unread` })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Mark as read/ }).first()).toBeFocused();
  });
});

test("one person never sees another's notifications or saved views, nor can change them", async ({ page, browser, baseURL }) => {
  const zed = await browser.newContext({ baseURL, extraHTTPHeaders: ZED });
  try {
    const theirs = (await (await zed.request.get("/api/prism/views")).json()) as { views: { id: number; name: string }[] };
    expect(theirs.views.map((v) => v.name)).toEqual([OTHERS_VIEW]);
    const view = theirs.views[0];
    const bell = (await (await zed.request.get("/api/prism/notifications")).json()) as { unread: number; items: { id: number }[] };
    const notification = bell.items[0].id;

    const mine = (await (await page.request.get("/api/prism/notifications")).json()) as { items: { id: number }[] };
    expect(mine.items.map((i) => i.id)).not.toContain(notification);
    expect((await page.request.delete(`/api/prism/views/${view.id}`)).status()).toBe(404);
    expect((await page.request.patch(`/api/prism/views/${view.id}`, { data: { name: "taken" } })).status()).toBe(404);
    await page.request.post("/api/prism/notifications/read", { data: { ids: [notification] } });
    expect(((await (await zed.request.get("/api/prism/notifications")).json()) as { unread: number }).unread).toBe(bell.unread);

    await page.goto("/prism");
    await expect(sidebar(page).getByRole("link", { name: PINNED })).toBeVisible();
    await expect(page.getByText(OTHERS_VIEW)).toHaveCount(0);
    await ready(page);
    await page.getByRole("button", { name: "Quick switcher" }).click();
    await expect(switcher(page).getByRole("option", { name: PINNED })).toBeVisible();
    await expect(switcher(page).getByRole("option", { name: OTHERS_VIEW })).toHaveCount(0);

    const other = await zed.newPage();
    await other.goto("/prism/notifications");
    await expect(other.getByRole("region", { name: "Notifications" }).getByRole("listitem")).toHaveCount(bell.items.length);
    await expect(sidebar(other).getByRole("link", { name: OTHERS_VIEW })).toBeVisible();
    await expect(other.getByText(PINNED, { exact: true })).toHaveCount(0);
  } finally {
    await zed.close();
  }
});

test.describe("quick switcher", () => {
  test("Ctrl+K opens it, a number finds the pull request, Enter opens it", async ({ page }) => {
    await page.goto("/prism");
    await ready(page);
    await page.keyboard.press("Control+k");
    await expect(field(page)).toBeFocused();
    await expect(switcher(page).getByRole("group", { name: "Saved views" }).getByRole("option", { name: PINNED })).toBeVisible();
    await page.keyboard.type("#2");
    const selected = switcher(page).getByRole("option", { selected: true });
    await expect(selected).toContainText("Fix the gadget");
    await field(page).fill("widget");
    await expect(selected).toContainText("Add the widget");
    await expect(field(page)).toHaveAttribute("aria-activedescendant", (await selected.getAttribute("id"))!);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/prism\/pull-requests\/\d+/);
    await expect(switcher(page)).toHaveCount(0);
  });
  test("the arrows move through the results and wrap; Escape closes and returns the focus to the button", async ({ page }) => {
    await page.goto("/prism");
    await ready(page);
    const button = page.getByRole("button", { name: "Quick switcher" });
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(switcher(page).getByRole("option", { name: PINNED })).toBeVisible(); // the saved views have arrived: the list no longer changes
    const selected = switcher(page).getByRole("option", { selected: true });
    await expect(selected).toHaveText("Pull Request List");
    await page.keyboard.press("ArrowDown");
    await expect(selected).toHaveText("Authored by me");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(selected).toHaveText(PINNED);
    await page.keyboard.press("Escape");
    await expect(switcher(page)).toHaveCount(0);
    await expect(button).toBeFocused();
  });
  test("offers recent documents when there are any", async ({ page }) => {
    await page.route("**/api/prism/docs/recent", (r) => r.fulfill({ json: { success: true, items: [{ repositoryId: "9", repoFullName: "e2e-org/handbook", path: "guides/setup.md", ref: null, pinned: true, openedAt: "2026-01-01T00:00:00Z", href: "/prism/docs/9/guides/setup.md" }] } }));
    await page.goto("/prism");
    await ready(page);
    await page.getByRole("button", { name: "Quick switcher" }).click();
    await field(page).fill("handbook");
    await expect(switcher(page).getByRole("option", { name: /guides\/setup\.md/ })).toHaveAttribute("href", "/prism/docs/9/guides/setup.md");
  });
  test("does not take the shortcut from someone writing a comment", async ({ page }) => {
    await openSeededPullRequest(page);
    await ready(page);
    const box = page.locator("#main-content textarea").first();
    await box.fill("some text");
    await box.press("Control+k");
    await box.press("Meta+k");
    await expect(switcher(page)).toHaveCount(0);
    await expect(box).toBeFocused();
  });
});

test.describe("sidebar", () => {
  test("a pinned view is the current page while it is open, and only it", async ({ page }) => {
    await page.goto("/prism");
    await sidebar(page).getByRole("link", { name: PINNED }).click();
    await expect(page).toHaveURL(/q=label/);
    await expect(sidebar(page).locator('[aria-current="page"]')).toHaveText(PINNED);
    await expect(page.getByRole("link", { name: "Add the widget" })).toBeVisible();
  });
  test("shows the open counts of the entries that are shown", async ({ page }) => {
    await page.route("**/api/prism/me/counts", (r) => r.fulfill({ json: { success: true, assigned: 3, reviewRequests: null } }));
    try {
      expect((await page.request.put("/api/prism/config", { data: { sidebarHidden: [] } })).ok()).toBe(true);
      await page.goto("/prism");
      await expect(sidebar(page).getByRole("link", { name: /^Assigned to me\s*3 open$/ })).toBeVisible();
      await expect(sidebar(page).getByRole("link", { name: "Review Request", exact: true })).toBeVisible();
    } finally {
      await page.request.put("/api/prism/config", { data: { sidebarHidden: ["assigned", "review-requests"] } }); // the default (lib/prism/sidebar.ts)
    }
  });
});

test("a search can be saved, pinned, opened from the sidebar and deleted", async ({ page }) => {
  const name = `Drafts ${Date.now()}`;
  await page.goto("/prism?q=is%3Adraft");
  await ready(page);
  await page.getByText(/^Saved views \(\d+\)$/).click();
  await page.getByLabel("Name for the list shown now").fill(name);
  await page.getByLabel("Pin to the sidebar").check();
  await page.getByRole("button", { name: "Save view" }).click();
  await expect(sidebar(page).getByRole("link", { name })).toHaveAttribute("href", "/prism?q=is%3Adraft");
  await page.getByRole("button", { name: `Unpin ${name} from the sidebar` }).click();
  await expect(sidebar(page).getByRole("link", { name })).toHaveCount(0);
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: `Delete ${name}` }).click();
  await expect(page.getByRole("list", { name: "Your saved views" }).getByText(name)).toHaveCount(0);
});

test.describe("pull requests", () => {
  test("the closed list marks one that changed since it was opened, and offers itself as CSV", async ({ page }) => {
    await page.goto("/prism?tab=closed");
    await expect(page.getByRole("listitem").filter({ hasText: "Fix the gadget" })).toContainText("Updated since you opened it");
    await expect(page.getByRole("listitem").filter({ hasText: "Ship the lever" })).not.toContainText("Updated since you opened it");
    const csv = await page.request.get((await page.getByRole("link", { name: /^Export CSV/ }).getAttribute("href"))!);
    expect(csv.headers()["content-type"]).toContain("text/csv");
    expect(await csv.text()).toContain("Fix the gadget");
  });
  test("a dashboard thread can be resolved, which folds it, and reopened", async ({ page }) => {
    await openSeededPullRequest(page);
    const thread = page.getByRole("region", { name: /^Dashboard comments/ });
    await thread.getByRole("button", { name: "Resolve thread" }).first().click();
    const folded = thread.locator("details", { hasText: "Resolved by" });
    await folded.first().locator("summary").click();
    await folded.first().getByRole("button", { name: "Reopen thread" }).click();
    await expect(folded).toHaveCount(0);
  });
  test("Refresh from GitHub says that it was asked for", async ({ page }) => {
    await page.route("**/api/prism/pull-requests/*/refresh", (r) => r.fulfill({ json: { success: true } })); // the real one would call GitHub
    await openSeededPullRequest(page);
    await page.getByRole("button", { name: "Refresh from GitHub" }).click();
    await expect(page.getByText("Asked GitHub. This page updates by itself.")).toBeVisible();
  });
  test("Insights opens from the sidebar and its figures lead to the pull requests behind them", async ({ page }) => {
    await page.goto("/prism");
    await sidebar(page).getByRole("link", { name: "Insights" }).click();
    await expect(page).toHaveTitle("Insights · PRISM");
    await expect(page.getByRole("heading", { name: "Merged in the last 12 weeks" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Merged per week" }).getByRole("link", { name: /: 1 merged$/ })).toHaveCount(1);
    await page.getByRole("region", { name: "Open now" }).getByRole("link", { name: /^Open \d+/ }).first().click();
    await expect(page.getByRole("link", { name: "Add the widget" })).toBeVisible();
  });
});

test.describe("settings", () => {
  test("the open tab is in the address and survives a reload", async ({ page }) => {
    await page.goto("/settings");
    await ready(page);
    await page.getByRole("tab", { name: "Integration" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/\/settings\?tab=users$/);
    await expect(page.getByRole("tab", { name: "Users" })).toBeFocused();
    await page.reload();
    await expect(page.getByRole("tab", { name: "Users" })).toHaveAttribute("aria-selected", "true");
  });
  test("asks before unsaved changes are lost, from the sidebar and from the quick switcher, and not without changes", async ({ page }) => {
    const asked: string[] = [];
    page.on("dialog", (d) => { asked.push(d.type()); void d.dismiss(); });
    await page.goto("/settings?tab=sidebar");
    await ready(page);
    await page.getByRole("checkbox", { name: /^Insights/ }).uncheck();
    await sidebar(page).getByRole("link", { name: "Pull Request List" }).click();
    await expect.poll(() => asked).toEqual(["confirm"]);
    await page.getByRole("button", { name: "Quick switcher" }).click();
    await expect(field(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => asked).toEqual(["confirm", "confirm"]);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/settings\?tab=sidebar$/);
    await page.getByRole("checkbox", { name: /^Insights/ }).check();
    await sidebar(page).getByRole("link", { name: "Pull Request List" }).click();
    await expect(page).toHaveURL(/\/prism$/);
    expect(asked).toHaveLength(2);
  });
  test("the activity log says who changed what, and nothing about anybody's GitHub link or the values", async ({ page }) => {
    await page.goto("/settings?tab=activity");
    const list = page.getByRole("list", { name: "Activity" });
    await expect(list).toContainText("Zed Reviewer changed settings: trusted GitHub account");
    await expect(list).not.toContainText(/zed-private|old-org/);
    await page.getByRole("combobox", { name: /^Show/ }).selectOption("comments");
    await expect(list).not.toContainText("changed settings");
    await expect(list).toContainText("Zed Reviewer resolved a thread on"); // other tests add comments of their own
    await list.getByRole("link", { name: "e2e-org/e2e-repo#1" }).first().click();
    await expect(page).toHaveURL(/\/prism\/pull-requests\/\d+/);
  });
  test("shows what is left to set up, the recent runs and what was given up on, and retries it", async ({ page }) => {
    const sent: unknown[] = [];
    await page.route("**/api/prism/sync/retry", (r) => { sent.push(r.request().postDataJSON()); return r.fulfill({ json: { success: true, pullRequests: 1, deliveries: 0 } }); }); // answered here, so the seeded one stays given up on
    await page.goto("/settings");
    await expect(page.getByRole("region", { name: "Setup checklist" })).toContainText(/\d of 9 steps done/);
    const runs = page.getByRole("table", { name: "Recent synchronisation runs" });
    await expect(runs.getByRole("row").nth(1)).toContainText("Failed");
    await expect(runs.getByRole("row").nth(2)).toContainText("First synchronisation");
    await page.getByRole("button", { name: "Retry e2e-org/e2e-repo" }).click();
    await expect(page.getByText("Put back in the queue: 1 pull request. They are tried again in the background.")).toBeVisible();
    await page.getByRole("button", { name: "Retry all" }).click();
    await expect.poll(() => sent).toEqual([{ repositoryId: expect.any(Number) }, {}]);
  });
});
