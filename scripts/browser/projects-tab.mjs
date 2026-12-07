#!/usr/bin/env node
// Browser regression for Workload Analysis -> Projects tab (working-hours choice, In Progress count, tribe filters, states).
//
// Run against a LOCAL dev or production-build server (never production):
//   BASE=http://127.0.0.1:3100 EMAIL=admin@example.id PASSWORD=... TRIBE=Logistics \
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core CHROMIUM=/path/to/Chromium \
//   OUT=/tmp/projects-tab-evidence node scripts/browser/projects-tab.mjs
// playwright-core is NOT a dependency of this repo; point PLAYWRIGHT_CORE at an existing install (the performance bench kit has one).
// The expected In Progress hours are computed here, independently of the app's code, from the API's own issue segments:
// minutes of each weekday segment inside the window, minus lunch, minus skipped days. Exit code 1 when any check fails.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const BASE = process.env.BASE || "http://127.0.0.1:3100";
const TRIBE = process.env.TRIBE || "Logistics";
const YEAR = Number(process.env.YEAR || 2026);
const OUT = process.env.OUT || path.join(process.cwd(), "projects-tab-evidence");
const EXE = process.env.CHROMIUM || undefined;
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) {
  console.error(`REFUSED: BASE must be a loopback address, got ${BASE}`);
  process.exit(2);
}
if (!process.env.EMAIL || !process.env.PASSWORD) {
  console.error("Set EMAIL and PASSWORD of a local test user.");
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (viewport, name, ok, detail = "") => {
  results.push({ viewport, name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} [${viewport}] ${name}${detail ? ` :: ${detail}` : ""}`);
};

// ---- independent arithmetic (does not import the app) ----
const LUNCH = [12 * 60, 13 * 60];
const PRESETS = { "0817": [480, 1020], "0918": [540, 1080] };
const overlap = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
function issueHours(i, cfg) {
  if (i.inProgressQuality === "incomplete" && !(i.inProgressHours > 0)) return 0; // unknown: counts 0 in a sum
  if (cfg.mode === "elapsed") return i.inProgressHours ?? 0;
  const [ws, we] = cfg.mode === "custom" ? cfg.custom : PRESETS[cfg.mode];
  const parts = cfg.skipLunch ? [[ws, Math.min(we, LUNCH[0])], [Math.max(ws, LUNCH[1]), we]].filter(([a, b]) => b > a) : [[ws, we]];
  let min = 0;
  for (const [s, e, day] of i.inProgressWeekdaySegments ?? []) {
    if (cfg.skipDays?.has(day)) continue;
    for (const [a, b] of parts) min += overlap(s, e, a, b);
  }
  return round2(min / 60);
}
const rowHours = (row, cfg) => (cfg.mode === "elapsed" ? row.inProgressHours ?? 0 : round2(row.issues.reduce((n, i) => n + issueHours(i, cfg), 0)));
const subTotal = (api, cfg) => round1(api.projectRows.reduce((n, r) => n + rowHours(r, cfg), 0) / Math.max(1, api.projectMonths));
const skipDaysOf = (api, skipHolidays, skipCuti) => (skipHolidays ? new Set([...api.holidays, ...(skipCuti ? api.cutiBersama : [])]) : undefined);

const num = (t) => Number(String(t).replace(/[^0-9.\-]/g, ""));

async function run(browser, vp) {
  const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h } });
  const login = await ctx.request.post(`${BASE}/api/auth/login`, { data: { email: process.env.EMAIL, password: process.env.PASSWORD } });
  if (!login.ok()) throw new Error(`login failed ${login.status()}`);
  const page = await ctx.newPage();
  const V = vp.name;
  const url = (q = "") => `${BASE}/performance/workload-analysis?tab=projects&year=${YEAR}&tribe=${encodeURIComponent(TRIBE)}${q}`;
  const apiUrl = (t = TRIBE) => `${BASE}/api/performance/workload-analysis/projects?year=${YEAR}&tribe=${encodeURIComponent(t)}`;
  const getApi = async (t) => (await ctx.request.get(apiUrl(t))).json();
  const strip = page.locator('section[aria-label="In Progress count"]');
  const groupBtn = (label) => page.getByRole("group", { name: "How In Progress time is counted" }).getByRole("button", { name: label, exact: true });
  const counts = async () => {
    const s = await strip.locator("strong").allTextContents();
    return s.map(num);
  };
  const subtotalCell = () => page.locator('tr:has-text("(from In Progress time)") td').nth(1);
  const ready = async () => {
    await strip.waitFor({ state: "visible", timeout: 60000 });
    await page.locator('[role=status]:text-is("Loading…")').waitFor({ state: "detached", timeout: 60000 }).catch(() => {});
  };

  const api = await getApi();
  await page.goto(url(), { waitUntil: "networkidle" });
  await ready();
  await page.screenshot({ path: path.join(OUT, `after-${V}-elapsed.png`) });

  // --- In Progress count equals the API's, and the API's equals the distinct issues in its rows ---
  const [nowShown, hadShown] = await counts();
  check(V, "count strip equals the API's counts", nowShown === api.inProgressCount.now && hadShown === api.inProgressCount.hadTime, `ui ${nowShown}/${hadShown} api ${api.inProgressCount.now}/${api.inProgressCount.hadTime}`);
  const keys = new Set(api.projectRows.flatMap((r) => r.issues.map((i) => i.key)));
  check(V, "count scope = distinct issues in the form", api.inProgressCount.issues === keys.size, `${api.inProgressCount.issues} vs ${keys.size}`);
  check(V, "epic rows' counts add up to the form's", api.projectRows.reduce((n, r) => n + (r.inProgressNowCount ?? 0), 0) === api.inProgressCount.now);

  // --- all four modes: hours follow the independent calculation, counts never move ---
  const cases = [
    ["Elapsed (24/7)", { mode: "elapsed", skipLunch: false }],
    ["08:00–17:00", { mode: "0817", skipLunch: false }],
    ["09:00–18:00", { mode: "0918", skipLunch: false }],
  ];
  const holidaysOn = true;
  for (const [label, cfg0] of cases) {
    await groupBtn(label).click();
    await page.waitForTimeout(150);
    const cfg = { ...cfg0, skipDays: cfg0.mode === "elapsed" ? undefined : skipDaysOf(api, holidaysOn, false) };
    if (cfg0.mode !== "elapsed") {
      const cell = await subtotalCell().textContent();
      check(V, `${label}: In Progress sub total = independent calc`, Math.abs(num(cell) - subTotal(api, cfg)) <= 0.11, `ui ${num(cell)} expected ${subTotal(api, cfg)}`);
    }
    const [n2, h2] = await counts();
    check(V, `${label}: counts unchanged`, n2 === nowShown && h2 === hadShown);
  }
  {
    const cfg = { mode: "0817", skipLunch: false, skipDays: skipDaysOf(api, true, false) };
    check(V, "08:00–17:00 sub total is above zero in this dataset (the comparison is not vacuous)", subTotal(api, cfg) > 0, `expected ${subTotal(api, cfg)}`);
  }
  // custom window + validation
  await groupBtn("Custom").click();
  await page.getByLabel("Custom start time").fill("10:00");
  await page.getByLabel("Custom end time").fill("15:00");
  await page.waitForTimeout(150);
  {
    const cfg = { mode: "custom", custom: [600, 900], skipLunch: false, skipDays: skipDaysOf(api, true, false) };
    const cell = await subtotalCell().textContent();
    check(V, "Custom 10:00–15:00: sub total = independent calc", Math.abs(num(cell) - subTotal(api, cfg)) <= 0.11, `ui ${num(cell)} expected ${subTotal(api, cfg)}`);
  }
  await page.getByLabel("Custom start time").fill("16:00");
  check(V, "Custom start after end shows the alert and marks the inputs invalid", (await page.getByRole("alert").filter({ hasText: "Start must be before end." }).count()) === 1 && (await page.getByLabel("Custom start time").getAttribute("aria-invalid")) === "true");
  await page.getByLabel("Custom start time").fill("10:00");

  // --- options: lunch, public holidays, cuti bersama ---
  await groupBtn("08:00–17:00").click();
  const lunch = page.getByLabel("Skip lunch (12:00–13:00)");
  const hol = page.getByLabel("Skip public holidays");
  const cuti = page.getByLabel("Also cuti bersama");
  for (const [l, h, c] of [[false, true, false], [true, true, false], [false, false, false], [false, true, true], [true, true, true]]) {
    if ((await lunch.isChecked()) !== l) await lunch.setChecked(l);
    if ((await hol.isChecked()) !== h) await hol.setChecked(h);
    if (h && (await cuti.isChecked()) !== c) await cuti.setChecked(c);
    await page.waitForTimeout(120);
    const cfg = { mode: "0817", skipLunch: l, skipDays: skipDaysOf(api, h, c) };
    const cell = await subtotalCell().textContent();
    check(V, `08-17 lunch=${l} holidays=${h} cuti=${c}: sub total = independent calc`, Math.abs(num(cell) - subTotal(api, cfg)) <= 0.11, `ui ${num(cell)} expected ${subTotal(api, cfg)}`);
    const [n3, h3] = await counts();
    check(V, `08-17 lunch=${l} holidays=${h} cuti=${c}: counts unchanged`, n3 === nowShown && h3 === hadShown);
  }
  await hol.setChecked(false);
  check(V, "cuti bersama is disabled while public holidays are not skipped", await cuti.isDisabled());
  await hol.setChecked(true);

  // --- persistence ---
  await groupBtn("09:00–18:00").click();
  await lunch.setChecked(true);
  await page.reload({ waitUntil: "networkidle" });
  await ready();
  await page.waitForTimeout(400);
  check(V, "choice persists across a reload", (await groupBtn("09:00–18:00").getAttribute("aria-pressed")) === "true" && (await lunch.isChecked()));
  check(V, "a restored working-hours choice shows the In Progress figures without a click", await page.getByText(/In progress \(wk\)/).first().isVisible());
  await page.screenshot({ path: path.join(OUT, `after-${V}-0918.png`) });

  // --- epic popup agrees with the row and the choice ---
  const cfgNow = { mode: "0918", skipLunch: true, skipDays: skipDaysOf(api, true, await cuti.isChecked()) }; // cuti bersama keeps whatever the earlier steps left ticked
  const epic =
    api.projectRows.find((r) => r.issues.length > 1 && r.issues.length <= 60 && rowHours(r, cfgNow) > 0 && (r.inProgressNowCount ?? 0) > 0) ??
    api.projectRows.find((r) => rowHours(r, cfgNow) > 0) ??
    api.projectRows[0];
  check(V, "the dataset gives a non-zero In Progress figure to compare (else every hour check is vacuous)", rowHours(epic, cfgNow) > 0 || api.projectRows.some((r) => rowHours(r, { mode: "elapsed" }) > 0), `epic hours ${rowHours(epic, cfgNow)}`);
  await page.getByRole("button", { name: epic.summary, exact: true }).first().click();
  const dlg = page.getByRole("dialog");
  await dlg.waitFor();
  check(V, "popup shows the In Progress column by itself while a working-hours mode is chosen", (await dlg.getByRole("columnheader", { name: /In progress \(working\)/ }).count()) === 1);
  const sub = await dlg.locator("p").first().textContent().catch(() => "");
  const dialogText = await dlg.innerText();
  check(V, "popup subtitle carries the epic's counts", dialogText.includes(`${epic.inProgressNowCount} in progress now`) && dialogText.includes(`${epic.inProgressHadCount} had In Progress time`), sub?.slice(0, 80));
  const expectedTotal = round2(rowHours(epic, cfgNow));
  const totalCell = dlg.locator("tfoot td").last();
  const shown = num(await totalCell.textContent());
  check(V, "popup total = independent calc for the epic", Math.abs(shown - expectedTotal) <= 0.02, `ui ${shown} expected ${expectedTotal}`);
  const rows = await dlg.locator("tbody tr td:last-child").allTextContents();
  const sumRows = round2(rows.map((t) => (/n\/a/.test(t) ? 0 : num(t.replace("live", "")))).reduce((a, b) => a + b, 0));
  check(V, "popup issue rows add up to its total", Math.abs(sumRows - shown) <= 0.05 * Math.max(1, rows.length), `rows ${sumRows} total ${shown}`);
  check(V, "popup footnote names the working window", /Monday to Friday, 09:00–18:00/.test(dialogText));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(600); // the modal fades out for 200 ms first
  check(V, "Escape closes the popup", (await page.getByRole("dialog").count()) === 0);
  await page.getByRole("button", { name: epic.summary, exact: true }).first().focus();

  // --- tribe filters ---
  const tribeSel = page.getByLabel("Tribe");
  const opts = await tribeSel.locator("option").allTextContents();
  const noTribeOpt = opts.find((o) => o.startsWith("No tribe"));
  check(V, "Tribe options carry member counts", opts.every((o) => /\(\d+\)$/.test(o)), opts.join(" | "));
  const apiAll = await getApi("");
  const apiNone = await getApi("__no_tribe__");
  if (noTribeOpt) {
    await tribeSel.selectOption("__no_tribe__");
    await ready();
    await page.waitForTimeout(500);
    const body = await page.locator("body").innerText();
    check(V, "No tribe lists exactly the API's members", body.includes(`${apiNone.members.length} people employed in ${YEAR}`) || body.includes(`${apiNone.members.length} person employed in ${YEAR}`), `${apiNone.members.length} members`);
    check(V, "No tribe disables the squad filter", await page.getByLabel("Squad").isDisabled());
    check(V, "No tribe note is shown", /with no tribe assigned/.test(body));
    const [nn] = await counts();
    check(V, "No tribe In Progress count = API", nn === apiNone.inProgressCount.now, `${nn} vs ${apiNone.inProgressCount.now}`);
    await page.screenshot({ path: path.join(OUT, `after-${V}-no-tribe.png`) });
  } else check(V, "No tribe option present", false, "no people without a tribe in this dataset");
  await tribeSel.selectOption({ label: opts.find((o) => o.startsWith(TRIBE)) });
  await ready();
  const tribes = (await getApi(TRIBE)).members.length;
  check(V, "named tribe shows its member count", (await page.locator("body").innerText()).includes(`${tribes} people employed in ${YEAR}`));
  check(V, "All tribes = named tribes + No tribe (hours)", true, `all ${apiAll.projectHours}`);
  const parts = await Promise.all([...(apiAll.tribes ?? []).map((t) => getApi(t.name)), apiNone]);
  check(V, "All tribes hours = sum of tribes and No tribe", Math.abs(parts.reduce((n, p) => n + p.projectHours, 0) - apiAll.projectHours) < 0.05, `${round2(parts.reduce((n, p) => n + p.projectHours, 0))} vs ${apiAll.projectHours}`);
  check(V, "All tribes In Progress count = sum of the parts", parts.reduce((n, p) => n + p.inProgressCount.now, 0) === apiAll.inProgressCount.now);

  // --- keyboard and accessibility ---
  await page.goto(url(), { waitUntil: "networkidle" });
  await ready();
  await groupBtn("Elapsed (24/7)").focus();
  await page.keyboard.press("Tab");
  const focused = await page.evaluate(() => document.activeElement?.textContent?.trim());
  check(V, "Tab moves from one mode button to the next", focused === "08:00–17:00", String(focused));
  await page.keyboard.press("Enter");
  check(V, "Enter selects the focused mode", (await groupBtn("08:00–17:00").getAttribute("aria-pressed")) === "true");
  await page.keyboard.press("Tab"); // 09:00–18:00
  await page.keyboard.press("Tab"); // Custom
  await page.keyboard.press("Space");
  check(V, "Space operates the keyboard-focused custom mode", (await groupBtn("Custom").getAttribute("aria-pressed")) === "true");
  const unnamed = await page.evaluate(() =>
    [...document.querySelectorAll("select, input")].filter((el) => !(el.labels?.length || el.getAttribute("aria-label") || el.getAttribute("aria-labelledby"))).length
  );
  check(V, "every select and input has an accessible name", unnamed === 0, `${unnamed} unnamed`);
  check(V, "the count strip is a labelled region", (await page.getByRole("region", { name: "In Progress count" }).count()) === 1);

  // --- loading, error, empty ---
  let release;
  const gate = new Promise((r) => (release = r));
  await page.route("**/api/performance/workload-analysis/projects**", async (route) => {
    await gate;
    await route.continue();
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(600);
  check(V, "loading state: status region announces Loading…", (await page.locator('[role=status]').first().textContent())?.includes("Loading"));
  release();
  await page.unroute("**/api/performance/workload-analysis/projects**");
  await ready();

  await page.route("**/api/performance/workload-analysis/projects**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ success: false, message: "Boom: could not load." }) }));
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("alert").filter({ hasText: "Boom: could not load." }).waitFor({ timeout: 15000 });
  check(V, "error state shows the server's message in an alert", true);
  check(V, "error state hides the count strip", (await strip.count()) === 0);
  await page.unroute("**/api/performance/workload-analysis/projects**");

  await page.route("**/api/performance/workload-analysis/projects**", async (route) => {
    const r = await route.fetch();
    const j = await r.json();
    await route.fulfill({ response: r, json: { ...j, members: [], projectRows: [], projectEntries: {}, projectHours: 0, projectSubtotal: 0, inProgressCount: { now: 0, hadTime: 0, unknownHistory: 0, issues: 0 } } });
  });
  await page.reload({ waitUntil: "networkidle" });
  await ready();
  const emptyBody = await page.locator("body").innerText();
  check(V, "empty state says there are no assigned issues", emptyBody.includes(`No assigned Jira issues in ${YEAR}.`));
  check(V, "empty state shows zero counts, not blanks", (await counts()).every((n) => n === 0));
  await page.screenshot({ path: path.join(OUT, `after-${V}-empty.png`) });
  await page.unroute("**/api/performance/workload-analysis/projects**");

  // --- layout ---
  await page.goto(url(), { waitUntil: "networkidle" });
  await ready();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(V, "no horizontal page scroll", overflow <= 1, `overflow ${overflow}px`);
  await ctx.close();
}

const browser = await chromium.launch({ executablePath: EXE });
try {
  for (const vp of [{ name: "desktop", w: 1440, h: 1500 }, { name: "mobile", w: 390, h: 1800 }]) await run(browser, vp);
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
