#!/usr/bin/env node
// Browser regression for Performance -> Team breakdown -> People trendline.
//
// Run against a LOCAL dev or production-build server (never production):
//   BASE=http://127.0.0.1:3000 PASSWORD=... PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core \
//   CHROMIUM=/path/to/Chromium OUT=/tmp/people-trendline-evidence node scripts/browser/people-trendline.mjs
// Users (override with MANAGER / ADMIN / SUPERVISOR): manager@example.id, admin@example.id, supervisor@example.id, all with PASSWORD.
// playwright-core is NOT a dependency of this repo; point PLAYWRIGHT_CORE at an existing install.
// The local database needs Confluence and GitHub switched on in settings for the full metric list (EXPECT_ALL_METRICS=0 to skip that check).
// Checks: placement under the table, role gating, every metric's roster figure against the Team API's own column, filter synchronisation
// (tribe, squad, search, date range), every matching person present regardless of pagination, roster (checkboxes, Top N / All, pin, trend
// filter), Team range mode, tooltip (hover, keyboard, LOCK and SCROLL, wheel forwarding), methodology drawer, data table, collapse,
// loading/empty/error states, and no horizontal page overflow on desktop and mobile. Exit code 1 on any failure.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const BASE = process.env.BASE || "http://127.0.0.1:3000";
const OUT = process.env.OUT || path.join(process.cwd(), "people-trendline-evidence");
const EXE = process.env.CHROMIUM || undefined;
const START = process.env.START || "2026-09-01";
const END = process.env.END || "2026-11-20";
const ALL_METRICS = process.env.EXPECT_ALL_METRICS !== "0";
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) {
  console.error(`REFUSED: BASE must be a loopback address, got ${BASE}`);
  process.exit(2);
}
if (!process.env.PASSWORD) {
  console.error("Set PASSWORD of the local test users.");
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const USERS = {
  manager: process.env.MANAGER || "manager@example.id",
  admin: process.env.ADMIN || "admin@example.id",
  supervisor: process.env.SUPERVISOR || "supervisor@example.id",
};

const results = [];
const check = (scope, name, ok, detail = "") => {
  results.push({ scope, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} [${scope}] ${name}${detail ? ` :: ${detail}` : ""}`);
};

// metric key -> [label shown in the picker, Team API column]
const METRICS = {
  completed_points: ["Completed points", "completed_point"],
  completed_tasks: ["Completed tasks", "completed_task"],
  assigned_points: ["Total points (created)", "total_point"],
  assigned_tasks: ["Total tasks (created)", "total_task"],
  defects: ["Defects", "defect_count"],
  bugs: ["Bugs", "bug_count"],
  confluence_created: ["Confluence pages created", "confluence_created"],
  confluence_updated: ["Confluence pages updated", "confluence_updated"],
  github_prs: ["GitHub PRs merged", "github_pr_total"],
};

async function login(browser, who, viewport) {
  const ctx = await browser.newContext({ viewport, baseURL: BASE });
  const res = await ctx.request.post("/api/auth/login", { data: { email: USERS[who], password: process.env.PASSWORD } });
  if (!res.ok()) throw new Error(`login ${who} failed: ${res.status()}`);
  return ctx;
}

async function openDashboard(ctx) {
  const page = await ctx.newPage();
  const trendReqs = [];
  page.on("request", (r) => r.url().includes("/api/performance/people-trendline") && trendReqs.push(new URL(r.url())));
  await page.goto(`/performance`, { waitUntil: "domcontentloaded" });
  await page.getByText("Team breakdown").first().waitFor({ timeout: 60000 });
  await page.locator("table tbody tr").first().waitFor({ timeout: 60000 }); // first load settled: it may reset the drafts
  const dates = page.locator('input[type="date"]');
  await dates.nth(0).fill(START);
  await dates.nth(1).fill(END);
  const applied = page.waitForRequest((r) => r.url().includes("/api/performance?") && r.url().includes(`start_date=${START}`) && r.url().includes(`end_date=${END}`), { timeout: 60000 });
  await page.getByRole("button", { name: "Apply filters" }).click();
  await applied;
  await page.waitForLoadState("networkidle");
  return { page, trendReqs };
}

const browser = await chromium.launch({ executablePath: EXE, headless: true });

for (const vp of [{ name: "desktop", width: 1440, height: 900 }, { name: "mobile", width: 390, height: 844 }]) {
  const scope = vp.name;
  const ctx = await login(browser, "manager", { width: vp.width, height: vp.height });
  const { page, trendReqs } = await openDashboard(ctx);
  const section = page.locator('section[aria-label="People trendline"]');
  await section.waitFor({ timeout: 60000 });
  await section.locator('[data-testid="people-trendline"]').waitFor({ timeout: 60000 });
  const roster = section.locator('ul[aria-label="Legend"] > li');
  const lines = () => section.locator("svg[role=application] g[data-person]").count();
  const metricSelect = section.getByLabel("Metric", { exact: true });

  // ---- the chart fills its column ----
  const fillsMain = await section.locator('[data-testid="people-trendline"]').evaluate((w) => { const svg = w.querySelector("svg[role=application]"); return svg.getBoundingClientRect().width / w.getBoundingClientRect().width; });
  check(scope, "the chart fills its column", fillsMain > 0.95, `${Math.round(fillsMain * 100)}%`);

  // ---- placement and header ----
  const placed = await page.evaluate(() => {
    const s = document.querySelector('section[aria-label="People trendline"]');
    const card = s?.closest("section#workload");
    const table = card?.querySelector("table");
    return !!(card && table && table.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING && card.querySelector("h2")?.textContent === "Team breakdown");
  });
  check(scope, "People trendline sits inside Team breakdown, after the table", placed);
  check(scope, "header: People trendline + Admin & Manager badge", /People trendline/.test(await section.locator("h3").first().textContent()) && /Admin & Manager only/.test(await section.locator("header").first().textContent()));

  // ---- people: every matching person, not one page ----
  const totalText = await page.locator("text=/people\\s+\\d+–\\d+\\s+of\\s+\\d+/").first().textContent();
  const total = Number(/of\s+(\d+)/.exec(totalText)[1]);
  check(scope, "roster lists every person the table's pagination counts", (await roster.count()) === total, `roster ${await roster.count()} / table total ${total}`);

  // ---- every metric: roster figure == the Team API's own column, for every person ----
  const teamApi = await page.evaluate(async ({ start, end }) => {
    const rows = {};
    let p = 1;
    for (;;) {
      const r = await (await fetch(`/api/performance?start_date=${start}&end_date=${end}&page=${p}&per_page=50&sort=name`, { cache: "no-store" })).json();
      for (const x of r.data) rows[x.name] = x;
      if (p >= r.meta.pagination.last_page) break;
      p++;
    }
    return rows;
  }, { start: START, end: END });
  const options = await metricSelect.locator("option").evaluateAll((os) => os.map((o) => o.value));
  if (ALL_METRICS) check(scope, "metric picker offers all nine table-backed metrics", JSON.stringify([...options].sort()) === JSON.stringify(Object.keys(METRICS).sort()), options.join(","));
  for (const key of options) {
    const [label, column] = METRICS[key];
    await metricSelect.selectOption(key);
    await page.waitForTimeout(150);
    const fig = await roster.evaluateAll((lis) => Object.fromEntries(lis.map((li) => [li.querySelector("span.truncate").textContent.trim(), li.querySelector("[title='The figure in the table above']").textContent.replace(/[^0-9.]/g, "")])));
    let diff = 0;
    for (const [name, v] of Object.entries(fig)) if (Number(v) !== Number(teamApi[name]?.[column] ?? 0)) diff++;
    check(scope, `${label}: every roster figure equals the table's ${column}`, diff === 0, `${Object.keys(fig).length} people, ${diff} differ`);
    const sub = await section.locator("header p").first().textContent();
    check(scope, `${label}: the subtitle names the metric`, sub.toLowerCase().includes(label.toLowerCase()), sub.trim());
  }
  await metricSelect.selectOption("completed_points");

  // the visible Completed cells of the rows on screen contain the roster's figure
  const names = await page.locator("table tbody tr").evaluateAll((trs) => trs.slice(0, 5).map((tr) => tr.textContent));
  let vis = 0;
  for (const text of names) {
    const who = Object.keys(teamApi).find((n) => text.includes(n));
    if (!who) continue;
    const t = (await page.locator("table tbody tr", { hasText: who }).first().locator("td").allTextContents()).map((c) => c.trim());
    if (t.includes(String(teamApi[who].completed_point)) && t.includes(String(teamApi[who].completed_task))) vis++;
  }
  check(scope, "table cells on screen contain the same Completed figures the roster shows", names.length > 0 && vis === names.length, `${vis}/${names.length} sampled rows`);

  // ---- request: applied filters only ----
  const last = trendReqs.at(-1);
  check(scope, "trendline request carries the applied date range", last?.searchParams.get("start_date") === START && last?.searchParams.get("end_date") === END, last?.search);
  check(scope, "trendline request never carries page / sort / per_page", !["page", "sort", "per_page"].some((k) => last?.searchParams.has(k)));

  // ---- chart + roster behaviour ----
  const before = await lines();
  check(scope, "draws the top 8 by default", before === Math.min(8, total), `${before} lines`);
  check(scope, "Top 8 is the pressed preset", (await section.getByRole("button", { name: /^Top \d+$/ }).getAttribute("aria-pressed")) === "true");
  const first = roster.first().locator("button[aria-label^='Hide'], button[aria-label^='Show']").first();
  await first.click();
  check(scope, "roster checkbox hides a line", (await lines()) === before - 1 && (await first.getAttribute("aria-pressed")) === "false");
  await first.click();
  check(scope, "roster checkbox shows it again", (await lines()) === before);
  await section.getByRole("button", { name: /^All \(\d+\)$/ }).click();
  check(scope, "All shows every person", (await lines()) === total, `${await lines()} / ${total}`);
  await section.getByRole("button", { name: /^Top \d+$/ }).click();

  const pinBtn = roster.nth(1).locator("button[title^='Pin']").first();
  await pinBtn.click();
  check(scope, "clicking a roster row pins it (Pinned tag + chip)", (await roster.nth(1).textContent()).includes("Pinned") && (await section.getByText(/^Pinned:/).count()) === 1);
  for (const i of [2, 3, 4]) await roster.nth(i).locator("button[title^='Pin'], button[title^='Unpin']").first().click();
  const pinnedNow = await section.locator("ul[aria-label=Legend] span", { hasText: /^Pinned$/ }).count();
  check(scope, "at most 3 people stay pinned", pinnedNow === 3, `${pinnedNow}`);
  await section.getByRole("button", { name: /^Pinned:/ }).click();
  check(scope, "the pinned chip clears the pins", (await section.getByText(/^Pinned:/).count()) === 0);

  const pillTotals = await section.locator('[role=group][aria-label$=" by trend"] button').evaluateAll((bs) => bs.map((b) => [b.textContent.replace(/\d+$/, "").trim(), Number(/(\d+)$/.exec(b.textContent)[1])]));
  const allN = pillTotals.find(([n]) => n === "All")[1];
  const parts = pillTotals.filter(([n]) => n !== "All").reduce((s, [, c]) => s + c, 0);
  check(scope, "trend filter counts add up to everyone", allN === total && parts === total, JSON.stringify(pillTotals));
  const some = pillTotals.find(([n, c]) => n !== "All" && c > 0 && c < total);
  if (some) {
    await section.getByRole("button", { name: new RegExp(`^${some[0]}\\s`) }).click();
    check(scope, `trend filter "${some[0]}" narrows the roster to its count`, (await roster.count()) === some[1], `${await roster.count()} / ${some[1]}`);
    await section.getByRole("button", { name: /^All\s+\d+$/ }).first().click();
  }

  // ---- Team range + focus mode ----
  await section.getByRole("button", { name: "Team Range + Focus" }).click();
  check(scope, "Team Range + Focus draws the min-max band and shows its legend", (await section.locator("svg[role=application] polygon").count()) >= 1 && (await section.getByText(/Team min–max range/).count()) === 1);
  await section.getByRole("button", { name: "Multi-Line Trend" }).click();
  check(scope, "back to Multi-Line removes the band", (await section.locator("svg[role=application] polygon").count()) === 0);

  // ---- zones ----
  check(scope, "ramp-up window is drawn", (await section.locator('[data-testid="warmup-band"]').count()) === 1);
  check(scope, "in-progress period is drawn when the current week is incomplete", (await section.locator('[data-testid="inprogress-band"]').count()) === 1);

  // ---- tooltip: hover, keyboard, lock and scroll ----
  await section.getByRole("button", { name: /^All \(\d+\)$/ }).click(); // many rows, so the list overflows
  const svg = section.locator("svg[role=application]");
  await section.scrollIntoViewIfNeeded();
  const tipBox = await svg.boundingBox();
  await page.mouse.move(tipBox.x + tipBox.width * 0.5, tipBox.y + 150);
  const tooltip = section.locator('[data-testid="trendline-tooltip"]');
  await tooltip.waitFor({ timeout: 5000 });
  const list = tooltip.locator("div[aria-label]");
  check(scope, "pointer hover shows the week's tooltip listing people", (await list.locator("> div").count()) > 0);
  const overflows = await list.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
  check(scope, "with everyone shown the tooltip list overflows (so it needs scrolling)", overflows);
  // wheel while hovering scrolls the list, not the page
  const y0 = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(200);
  const st = await list.evaluate((el) => el.scrollTop);
  const y1 = await page.evaluate(() => window.scrollY);
  check(scope, "mouse wheel over the chart scrolls the tooltip list while it overflows", st > 0, `scrollTop ${st}`);
  check(scope, "...and does not scroll the page meanwhile", Math.abs(y1 - y0) < 2, `page ${y0} -> ${y1}`);
  // click locks it; a locked tooltip is interactive and scrollable under the pointer
  await page.mouse.click(tipBox.x + tipBox.width * 0.5, tipBox.y + 150);
  check(scope, "clicking a week locks the tooltip (data-locked, hint says so)", (await tooltip.getAttribute("data-locked")) === "true" && /Locked/.test(await tooltip.textContent()));
  const tb = await tooltip.boundingBox();
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
  check(scope, "the locked tooltip stays open when the pointer moves onto it", (await tooltip.count()) === 1);
  await list.evaluate((el) => (el.scrollTop = 0));
  const lb = await list.boundingBox();
  await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2);
  await page.mouse.wheel(0, 150);
  await page.waitForTimeout(200);
  check(scope, "the locked tooltip list scrolls with the wheel under the pointer", (await list.evaluate((el) => el.scrollTop)) > 0);
  await page.screenshot({ path: path.join(OUT, `tooltip-locked-${scope}.png`), clip: { x: Math.max(0, tipBox.x - 10), y: Math.max(0, tipBox.y - 60), width: Math.min(vp.width - Math.max(0, tipBox.x - 10), tipBox.width + 20), height: 470 } });
  await svg.focus();
  await page.keyboard.press("Escape");
  check(scope, "Escape releases the lock and closes the tooltip", (await section.locator('[data-testid="trendline-tooltip"]').count()) === 0);
  await page.keyboard.press("ArrowRight");
  check(scope, "ArrowRight on the focused chart opens the tooltip", (await section.locator('[data-testid="trendline-tooltip"]').count()) === 1);
  await page.keyboard.press("Enter");
  check(scope, "Enter locks it from the keyboard", (await tooltip.getAttribute("data-locked")) === "true");
  await page.keyboard.press("Escape");
  await section.getByRole("button", { name: /^Top \d+$/ }).click();

  // ---- methodology ----
  await section.getByRole("button", { name: "Methodology" }).click();
  const notes = await section.locator('[data-testid="trendline-notes"]').textContent();
  check(scope, "methodology states it is not a performance rating", /not a productivity or performance rating/.test(notes));
  check(scope, "methodology documents ramp-up, N/A, gaps and the real zero", /Ramp-up/.test(notes) && /N\/A means not enough history/.test(notes) && /is a real zero/.test(notes));
  check(scope, "methodology names the table column it matches", /Completed · Points/.test(notes));
  await metricSelect.selectOption("defects");
  check(scope, "methodology follows the metric", /Quality · Def/.test(await section.locator('[data-testid="trendline-notes"]').textContent()));
  await metricSelect.selectOption("completed_points");
  await section.getByRole("button", { name: "Methodology" }).click();

  // ---- GitHub: weeks the capped read dropped are shown as unknown ----
  if (options.includes("github_prs")) {
    await metricSelect.selectOption("github_prs");
    const body = await page.evaluate(async (q) => (await fetch(`/api/performance/people-trendline?${q}`)).json(), `start_date=${START}&end_date=${END}`);
    const leadMissing = body.buckets.github?.[0]?.missing === true;
    const bands = await section.locator('[data-testid="nodata-band"]').count();
    check(scope, "GitHub: when the capped read dropped the oldest weeks, the chart marks them No data (and only then)", leadMissing ? bands === 1 : bands === 0, `api leadMissing=${leadMissing}, bands=${bands}`);
    await metricSelect.selectOption("completed_points");
  }

  // ---- data table ----
  await section.getByRole("button", { name: /Weekly breakdown data table/ }).click();
  const rowsInTable = await section.locator("table tbody tr").count();
  check(scope, "data table lists every person", rowsInTable === total, `${rowsInTable}/${total}`);
  const firstBefore = await section.locator("table tbody tr").first().locator("th").textContent();
  await section.getByRole("button", { name: /^Contributor/ }).click();
  const firstAfter = await section.locator("table tbody tr").first().locator("th").textContent();
  check(scope, "sorting the data table by Contributor reorders it", firstBefore !== firstAfter);
  check(scope, "ramp-up columns are labelled in the table header", (await section.locator("table thead").textContent()).includes("Ramp-up"));
  await section.getByRole("button", { name: /Weekly breakdown data table/ }).click();

  // ---- overflow + screenshots ----
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(scope, "no horizontal page overflow", overflow <= 1, `${overflow}px`);
  await section.scrollIntoViewIfNeeded();
  await section.screenshot({ path: path.join(OUT, `trendline-${scope}.png`) });
  await section.getByRole("button", { name: "Team Range + Focus" }).click();
  await section.screenshot({ path: path.join(OUT, `trendline-band-${scope}.png`) });
  await section.getByRole("button", { name: "Multi-Line Trend" }).click();
  await section.getByRole("button", { name: "Methodology" }).click();
  await section.getByRole("button", { name: /Weekly breakdown data table/ }).click();
  await section.screenshot({ path: path.join(OUT, `trendline-expanded-${scope}.png`) });
  await section.getByRole("button", { name: /Weekly breakdown data table/ }).click();
  await section.getByRole("button", { name: "Methodology" }).click();

  // ---- Squads and Tribes tabs: one line per group, equal to the table's own rollup rows ----
  const rollups = await page.evaluate(async ({ start, end }) => (await (await fetch(`/api/performance?start_date=${start}&end_date=${end}&page=1&per_page=1`, { cache: "no-store" })).json()).rollups, { start: START, end: END });
  for (const [tab, key, title, group] of [["Squads", "squads", "Squad trendline", "squad"], ["Tribes", "tribes", "Tribe trendline", "tribe"]]) {
    await page.locator("#workload [role=tablist] button", { hasText: tab }).click();
    const nowCount = await page.locator(`section[aria-label="${title}"] ul[aria-label="Legend"] > li`).count();
    check(scope, `${tab}: right after switching, the new panel shows nothing (loading) or exactly its own groups, never the old view's rows`, nowCount === 0 || nowCount === rollups[key].length, `${nowCount} rows, expected 0 or ${rollups[key].length}`);
    const gsec = page.locator(`section[aria-label="${title}"]`);
    await gsec.locator('[data-testid="people-trendline"]').waitFor({ timeout: 60000 });
    const gRoster = gsec.locator('ul[aria-label="Legend"] > li');
    await page.waitForFunction((n) => document.querySelectorAll('section ul[aria-label="Legend"] > li').length === n, rollups[key].length, { timeout: 60000 }).catch(() => {});
    check(scope, `${tab} tab shows the "${title}" panel (and no People panel)`, (await gsec.count()) === 1 && (await page.locator('section[aria-label="People trendline"]').count()) === 0);
    check(scope, `${tab}: the request asks for group=${group} and still carries the applied range`, trendReqs.at(-1)?.searchParams.get("group") === group && trendReqs.at(-1)?.searchParams.get("start_date") === START, trendReqs.at(-1)?.search);
    const names = await gRoster.evaluateAll((lis) => lis.map((li) => li.querySelector("span.truncate").textContent.trim()));
    const want = rollups[key].map((r) => r.key);
    check(scope, `${tab}: the roster lists the table's ${want.length} groups`, JSON.stringify([...names].sort()) === JSON.stringify([...want].sort()), `roster ${names.length} / table ${want.length}`);
    const peopleCount = await gRoster.evaluateAll((lis) => lis.map((li) => Number(/(\d+) (?:person|people)/.exec(li.textContent)?.[1] ?? 0)).reduce((a, b) => a + b, 0));
    check(scope, `${tab}: member counts add up to the table's people`, peopleCount === rollups[key].reduce((a, r) => a + r.member_count, 0), `${peopleCount}`);
    const gOptions = await gsec.getByLabel("Metric", { exact: true }).locator("option").evaluateAll((os) => os.map((o) => o.value));
    for (const k of gOptions) {
      const column = METRICS[k][1];
      await gsec.getByLabel("Metric", { exact: true }).selectOption(k);
      await page.waitForTimeout(120);
      const fig = await gRoster.evaluateAll((lis) => Object.fromEntries(lis.map((li) => [li.querySelector("span.truncate").textContent.trim(), li.querySelector("[title='The figure in the table above']").textContent.replace(/[^0-9.]/g, "")])));
      const bad = rollups[key].filter((r) => Number(fig[r.key]) !== Number(r[column] ?? 0)).length;
      check(scope, `${tab} / ${METRICS[k][0]}: every group's figure equals the table's rollup ${column}`, bad === 0, `${rollups[key].length} groups, ${bad} differ`);
    }
    await gsec.getByLabel("Metric", { exact: true }).selectOption("completed_points");
    const gsvg = gsec.locator("svg[role=application]");
    const fills = await gsec.locator('[data-testid="people-trendline"]').evaluate((w) => { const svg = w.querySelector("svg[role=application]"); return svg.getBoundingClientRect().width / w.getBoundingClientRect().width; });
    check(scope, `${tab}: the chart fills its column after switching view`, fills > 0.95, `${Math.round(fills * 100)}%`);
    await gsec.scrollIntoViewIfNeeded();
    const gb = await gsvg.boundingBox();
    await page.mouse.move(gb.x + gb.width * 0.5, gb.y + 150);
    check(scope, `${tab}: the week tooltip lists groups`, (await gsec.locator('[data-testid="trendline-tooltip"] div[aria-label] > div').count()) > 0);
    await page.mouse.move(2, 2);
    const gHead = await gsec.locator("header").first().textContent();
    check(scope, `${tab}: header keeps the Admin & Manager badge`, /Admin & Manager only/.test(gHead));
    await gsec.getByRole("button", { name: "Methodology" }).click();
    check(scope, `${tab}: methodology explains the grouping (sum of members, Unassigned)`, /adds up the (squad|tribe)'s members/.test(await gsec.locator('[data-testid="trendline-notes"]').textContent()));
    await gsec.getByRole("button", { name: "Methodology" }).click();
    await gsec.getByRole("button", { name: /Weekly breakdown data table/ }).click();
    check(scope, `${tab}: data table has one row per group and a ${tab.slice(0, -1)} column`, (await gsec.locator("table tbody tr").count()) === want.length && (await gsec.locator("table thead").textContent()).includes(group === "squad" ? "Squad" : "Tribe"));
    await gsec.getByRole("button", { name: /Weekly breakdown data table/ }).click();
    check(scope, `${tab}: no horizontal page overflow`, (await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
    await gsec.screenshot({ path: path.join(OUT, `trendline-${key}-${scope}.png`) });
  }
  await page.locator("#workload [role=tablist] button", { hasText: "People" }).click();
  await section.locator('[data-testid="people-trendline"]').waitFor({ timeout: 60000 });
  await page.waitForFunction((n) => document.querySelectorAll('section ul[aria-label="Legend"] > li').length === n, total, { timeout: 60000 }).catch(() => {});
  const fillsBack = await section.locator('[data-testid="people-trendline"]').evaluate((w) => { const svg = w.querySelector("svg[role=application]"); return svg.getBoundingClientRect().width / w.getBoundingClientRect().width; });
  check(scope, "back on People: the chart fills its column", fillsBack > 0.95, `${Math.round(fillsBack * 100)}%`);
  check(scope, "back on People: the People trendline returns", (await page.locator('section[aria-label="People trendline"]').count()) === 1 && (await roster.count()) === total);

  // ---- filters: tribe / squad / search narrow the roster exactly like the table ----
  const tribe = page.getByLabel("Tribe filter");
  const tribes = await tribe.locator("option").allTextContents();
  const pickTribe = tribes.find((t) => t && !/all/i.test(t));
  const rosterCountIs = (n) => page.waitForFunction((k) => document.querySelectorAll('section[aria-label="People trendline"] ul[aria-label="Legend"] > li').length === k, n, { timeout: 30000 }).catch(() => {});
  const tableTotal = async () => Number(/of\s+(\d+)/.exec(await page.locator("text=/people\\s+\\d+–\\d+\\s+of\\s+\\d+/").first().textContent())[1]);
  if (pickTribe) {
    await tribe.selectOption({ label: pickTribe });
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.waitForTimeout(1500);
    const t2 = await tableTotal();
    await rosterCountIs(t2);
    check(scope, `tribe filter "${pickTribe}": roster count equals the table's total`, (await roster.count()) === t2, `roster ${await roster.count()} / table ${t2}`);
    check(scope, "tribe filter reaches the trendline request", trendReqs.at(-1)?.searchParams.get("tribe") === pickTribe);
    const squads = await page.getByLabel("Squad filter").locator("option").allTextContents();
    const pickSquad = squads.find((t) => t && !/all/i.test(t));
    if (pickSquad) {
      await page.getByLabel("Squad filter").selectOption({ label: pickSquad });
      await page.getByRole("button", { name: "Apply filters" }).click();
      await page.waitForTimeout(1500);
      const t3 = await tableTotal();
      await rosterCountIs(t3);
      check(scope, `squad filter "${pickSquad}": roster count equals the table's total`, (await roster.count()) === t3, `roster ${await roster.count()} / table ${t3}`);
    }
    await tribe.selectOption({ index: 0 });
    await page.getByLabel("Squad filter").selectOption({ index: 0 });
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.waitForTimeout(1200);
  }
  const someone = Object.keys(teamApi)[3];
  await page.getByPlaceholder(/Search name/).fill(someone);
  await page.getByRole("button", { name: "Apply filters" }).click();
  await page.waitForTimeout(1500);
  await page.waitForFunction((n) => [...document.querySelectorAll('section[aria-label="People trendline"] ul[aria-label="Legend"] > li')].some((li) => li.textContent.includes(n)), someone, { timeout: 30000 }).catch(() => {});
  const legNames = await roster.evaluateAll((lis) => lis.map((li) => li.querySelector("span.truncate").textContent.trim()));
  check(scope, "search narrows the roster to the same person as the table", legNames.length >= 1 && legNames.includes(someone) && legNames.every((n) => n.toLowerCase().includes(someone.toLowerCase())), legNames.join(", "));

  await page.getByPlaceholder(/Search name/).fill("zzzz-no-such-person");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await section.getByText("No people match the current filters.").waitFor({ timeout: 30000 }).then(() => check(scope, "empty state when nothing matches", true), () => check(scope, "empty state when nothing matches", false));
  await page.screenshot({ path: path.join(OUT, `empty-${scope}.png`) });

  await page.getByPlaceholder(/Search name/).fill("");
  await page.route("**/api/performance/people-trendline**", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ success: false, message: "Failed to load the people trendline." }) }));
  await page.getByRole("button", { name: "Apply filters" }).click();
  await section.getByRole("alert").waitFor({ timeout: 30000 }).then(() => check(scope, "error state shows the message and a Retry button", true), () => check(scope, "error state shows the message and a Retry button", false));
  await page.screenshot({ path: path.join(OUT, `error-${scope}.png`) });
  await page.unroute("**/api/performance/people-trendline**");
  await section.getByRole("button", { name: "Retry" }).click();
  await section.locator('[data-testid="people-trendline"]').waitFor({ timeout: 30000 }).then(() => check(scope, "Retry recovers", true), () => check(scope, "Retry recovers", false));

  const toggle = section.locator("header button[aria-expanded]").first();
  await toggle.click();
  check(scope, "panel collapses (aria-expanded=false, body hidden)", (await toggle.getAttribute("aria-expanded")) === "false" && (await section.locator('[data-testid="people-trendline"]').count()) === 0);
  await toggle.click();
  check(scope, "panel expands again", (await toggle.getAttribute("aria-expanded")) === "true");
  await ctx.close();
}

// ---- roles ----
{
  const ctx = await login(browser, "admin", { width: 1440, height: 900 });
  const { page } = await openDashboard(ctx);
  const ok = await page.locator('section[aria-label="People trendline"]').waitFor({ timeout: 60000 }).then(() => true, () => false);
  check("roles", "admin sees the People trendline", ok);
  await ctx.close();
}
{
  const ctx = await login(browser, "supervisor", { width: 1440, height: 900 });
  const { page, trendReqs } = await openDashboard(ctx);
  await page.waitForTimeout(3000);
  check("roles", "supervisor does not see the People trendline", (await page.locator('section[aria-label="People trendline"]').count()) === 0);
  check("roles", "supervisor's page never requests the endpoint", trendReqs.length === 0);
  const direct = await page.evaluate(async () => (await fetch("/api/performance/people-trendline?start_date=2026-09-01&end_date=2026-11-20")).status);
  check("roles", "supervisor calling the endpoint directly gets 403", direct === 403, `${direct}`);
  const old = await page.evaluate(async () => (await fetch("/api/performance/trends/jira?start_date=2026-09-01&end_date=2026-11-20")).status);
  check("roles", "supervisor keeps access to the existing trends endpoint", old === 200, `${old}`);
  await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
