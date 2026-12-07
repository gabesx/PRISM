#!/usr/bin/env node
// Browser regression for Workload Analysis -> Projects tab -> "Workload Trend Analysis" (chart, summary table, insights, filters).
//
// Run against a LOCAL dev or production-build server (never production):
//   BASE=http://127.0.0.1:3100 EMAIL=admin@example.id PASSWORD=... SUPERVISOR_EMAIL=supervisor@example.id TRIBE=Logistics \
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core CHROMIUM=/path/to/Chromium \
//   OUT=/tmp/workload-trend-evidence node scripts/browser/workload-trend.mjs
// playwright-core is NOT a dependency of this repo; point PLAYWRIGHT_CORE at an existing install.
// Every expected figure is computed here, independently of the app's code, from the API's own payload (issue weekday segments, holidays, leave,
// join / resign dates): capacity = (weekdays - holidays - leave) x 5 h; observed = union of the issues' minutes inside 08:00-17:00 on counted days.
// Exit code 1 when any check fails.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const BASE = process.env.BASE || "http://127.0.0.1:3100";
const TRIBE = process.env.TRIBE || "Logistics";
const YEAR = Number(process.env.YEAR || 2026);
const OUT = process.env.OUT || path.join(process.cwd(), "workload-trend-evidence");
const EXE = process.env.CHROMIUM || undefined;
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) {
  console.error(`REFUSED: BASE must be a loopback address, got ${BASE}`);
  process.exit(2);
}
if (!process.env.EMAIL || !process.env.PASSWORD) {
  console.error("Set EMAIL and PASSWORD of a local admin or manager user (and optionally SUPERVISOR_EMAIL with the same password).");
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (vp, name, ok, detail = "") => {
  results.push({ vp, name, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"} [${vp}] ${name}${detail ? ` :: ${detail}` : ""}`);
};

// ---------- independent arithmetic ----------
const pad = (n) => String(n).padStart(2, "0");
const round1 = (n) => Math.round(n * 10) / 10;
const WINDOW = [8 * 60, 17 * 60]; // the "08:00-17:00" button, no lunch removed
function monthRange(year, m) {
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return [`${year}-${pad(m)}-01`, `${year}-${pad(m)}-${pad(last)}`];
}
const isWeekday = (ymd) => ![0, 6].includes(new Date(`${ymd}T00:00:00Z`).getUTCDay());
function* days(from, to) {
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) yield d.toISOString().slice(0, 10);
}
const known = (i) => i.inProgressQuality !== undefined && i.inProgressQuality !== "incomplete";
/** One engineer-month: {status, capacity, hours, pct}. `issues` = the engineer's issues that feed the numerator, `scopeCount` = all of theirs. */
function expectedCell(api, member, issues, scopeCount, m) {
  const [ms, me] = monthRange(YEAR, m);
  if (ms > api.today) return { status: "future" };
  const from = [member.firstJoin || "", ms].sort().pop();
  const to = [member.resignDate || "9999-12-31", me, api.today].sort()[0];
  if (from > to) return { status: "not_employed" };
  const leave = new Set(member.leaveDates);
  const workdays = [...days(from, to)].filter((d) => isWeekday(d) && !api.holidays.includes(d) && !leave.has(d));
  const capacity = workdays.length * 5;
  if (capacity === 0) return { status: "no_capacity" };
  if (scopeCount === 0) return { status: "no_scope_issues", capacity };
  const k = issues.filter(known);
  if (k.length === 0 && issues.length > 0) return { status: "history_incomplete", capacity };
  const skip = new Set([...api.holidays, ...member.leaveDates]); // public holidays skipped, cuti bersama counted, leave left out
  const byDay = new Map();
  for (const i of k)
    for (const [s, e, day] of i.inProgressWeekdaySegments ?? []) {
      if (day < from || day > to || skip.has(day)) continue;
      const a = Math.max(s, WINDOW[0]);
      const b = Math.min(e, WINDOW[1]);
      if (b > a) byDay.set(day, [...(byDay.get(day) ?? []), [a, b]]);
    }
  let minutes = 0;
  for (const r of byDay.values()) {
    r.sort((x, y) => x[0] - y[0]);
    let cur = null;
    for (const [a, b] of r) {
      if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
      else {
        if (cur) minutes += cur[1] - cur[0];
        cur = [a, b];
      }
    }
    if (cur) minutes += cur[1] - cur[0];
  }
  const hours = Math.round((minutes / 60) * 100) / 100;
  const partial = api.today <= me;
  return { status: partial ? "partial" : "ok", capacity, hours, pct: round1((hours / capacity) * 100) };
}
function expectedFor(api, projectKeys = []) {
  const all = api.projectRows.flatMap((r) => r.issues.map((i) => ({ ...i, epic: r.key })));
  const out = new Map();
  for (const mem of api.members) {
    const scope = all.filter((i) => i.assigneeId === mem.id);
    const issues = projectKeys.length ? scope.filter((i) => projectKeys.includes(i.epic)) : scope;
    const cells = Array.from({ length: 12 }, (_, i) => expectedCell(api, mem, issues, scope.length, i + 1));
    const counted = cells.filter((c) => c.status === "ok");
    out.set(mem.name, { cells, avg: counted.length ? round1(counted.reduce((n, c) => n + c.pct, 0) / counted.length) : null, over: counted.filter((c) => c.pct > 100).length, counted: counted.length });
  }
  return out;
}

const apiPath = (qs) => `${BASE}/api/performance/workload-analysis/projects?${qs}`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

async function run(browser, vp) {
  const V = vp.name;
  const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h } });
  const login = await ctx.request.post(`${BASE}/api/auth/login`, { data: { email: process.env.EMAIL, password: process.env.PASSWORD } });
  if (!login.ok()) throw new Error(`login failed ${login.status()}`);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const requests = [];
  page.on("request", (r) => r.url().includes("/workload-analysis/projects?") && requests.push(new URL(r.url()).search));
  const url = (q = "") => `${BASE}/performance/workload-analysis?tab=projects&year=${YEAR}&tribe=${encodeURIComponent(TRIBE)}${q}`;
  const api = await (await ctx.request.get(apiPath(`year=${YEAR}&tribe=${encodeURIComponent(TRIBE)}`))).json();
  const section = page.getByTestId("workload-trend");
  const tableRows = () => page.locator('[data-testid="trend-table"] tbody tr');
  const settle = async () => {
    await section.waitFor({ state: "visible", timeout: 60000 });
    await page.locator('[role=status]:text-is("Loading…")').waitFor({ state: "detached", timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(250);
  };
  const avgOf = async (name) => {
    const t = await page.locator(`[data-testid="trend-table"] tbody tr:has(th:has-text("${name}")) td`).first().innerText();
    const m = /^(N\/A|[0-9.]+%)/.exec(t.trim());
    return !m || m[1] === "N/A" ? null : Number(m[1].replace("%", ""));
  };
  const allAvgs = async (exp) => {
    const bad = [];
    for (const [name, e] of exp) {
      if (!(await tableRows().filter({ has: page.locator(`th:has-text("${name}")`) }).count())) continue;
      const got = await avgOf(name);
      if (got !== e.avg) bad.push(`${name}: ui ${got} expected ${e.avg}`);
    }
    return bad;
  };

  await page.goto(url(), { waitUntil: "networkidle" });
  await settle();
  check(V, "section titled Workload Trend Analysis, inside the Projects tab, no new route", (await page.getByRole("heading", { name: "Workload Trend Analysis", level: 2 }).count()) === 1 && page.url().includes("tab=projects"));

  // --- elapsed (the page default) cannot be compared with capacity: N/A with the reason and a way out ---
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle" });
  await settle();
  check(V, "elapsed mode: N/A with a reason, no chart and no invented figure", (await page.getByTestId("trend-blocked").count()) === 1 && (await page.getByTestId("trend-chart").count()) === 0);
  await page.screenshot({ path: path.join(OUT, `${V}-0-blocked.png`) });
  await page.getByRole("button", { name: /Count in office hours/ }).click();
  await settle();
  check(V, "one click on the working-hours choice shows the chart", (await page.getByTestId("trend-chart").count()) === 1);

  // --- the figures equal the independent calculation ---
  const exp = expectedFor(api);
  const withAvg = [...exp.values()].filter((e) => e.avg !== null).length;
  check(V, "dataset is not vacuous: engineers with figures, some without", withAvg > 0 && withAvg < api.members.length, `${withAvg} of ${api.members.length}`);
  check(V, "one table row per engineer of the selection", (await tableRows().count()) === api.members.length, `${await tableRows().count()} vs ${api.members.length}`);
  const bad = await allAvgs(exp);
  check(V, "every engineer's average equals the independent calculation (N/A where no month is reliable)", bad.length === 0, bad.slice(0, 3).join("; "));
  check(V, "capacity line at 100% is drawn", (await page.getByTestId("capacity-line").count()) === 1);
  check(V, "future months are shaded, not plotted (the year is not over)", (await page.locator('[data-testid="trend-chart"] rect[fill="#f1f5f9"]').count()) === 1);
  await page.screenshot({ path: path.join(OUT, `${V}-1-chart.png`), fullPage: false });
  await section.screenshot({ path: path.join(OUT, `${V}-2-section.png`) });

  // --- tooltip: hover a drawn point, compare with the independent figure ---
  const circle = page.locator('[data-testid="trend-chart"] g[data-series]:not([data-series="team"]) circle').first();
  const hasPoints = (await circle.count()) > 0;
  check(V, "the chart draws points", hasPoints);
  if (hasPoints) {
    const box = await circle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const tip = page.getByTestId("trend-tooltip");
    await tip.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
    const t = (await tip.innerText().catch(() => "")).replace(/\s+/g, " ");
    const name = [...exp.keys()].find((n) => t.startsWith(n));
    const mi = MONTHS.findIndex((m) => t.includes(m));
    const e = name && mi >= 0 ? exp.get(name).cells[mi] : null;
    check(V, "tooltip names engineer and month and gives % and the hours behind it", !!name && mi >= 0 && /Utilization/.test(t) && /Recorded workload/.test(t) && /Available capacity/.test(t), t);
    check(V, "tooltip figures = independent calculation", !!e && e.pct !== undefined && t.includes(`${e.pct}%`) && t.includes(`${Math.round(e.hours * 10) / 10} h`) && t.includes(`${e.capacity} h`), JSON.stringify(e));
    await page.screenshot({ path: path.join(OUT, `${V}-3-tooltip.png`) });
    await page.mouse.move(2, 2);
  }

  // --- keyboard: focus the plot, arrows move through months and series, Escape clears ---
  await page.getByTestId("trend-chart").focus();
  await page.keyboard.press("ArrowRight");
  const tipText = async () => (await page.getByTestId("trend-tooltip").innerText().catch(() => "")).replace(/\s+/g, " ");
  check(V, "keyboard: ArrowRight lands on January", (await tipText()).includes("January"), await tipText());
  await page.keyboard.press("ArrowRight");
  check(V, "keyboard: ArrowRight again moves to February", (await tipText()).includes("February"));
  const before = await tipText();
  await page.keyboard.press("ArrowDown");
  check(V, "keyboard: ArrowDown moves to the next line", (await tipText()) !== before);
  check(V, "keyboard: the point is announced to screen readers", ((await page.locator('[role=status][aria-live=polite]').first().innerText().catch(() => "")) || "").includes("2026"));
  await page.keyboard.press("Escape");
  check(V, "keyboard: Escape closes the tooltip", (await page.getByTestId("trend-tooltip").count()) === 0);

  // --- legend: show / hide a line ---
  const legend = page.getByTestId("trend-legend").getByRole("button", { pressed: true }).filter({ hasNot: page.locator("text=Team") });
  const linesBefore = await page.locator('[data-testid="trend-chart"] g[data-series]:not([data-series="team"])').count();
  const firstName = ((await legend.nth(0).innerText()).split("\n")[0] || "").trim();
  const first = page.getByTestId("trend-legend").getByRole("button", { name: new RegExp(`^${firstName}`) });
  await first.click();
  const linesAfter = await page.locator('[data-testid="trend-chart"] g[data-series]:not([data-series="team"])').count();
  check(V, "legend: hiding an engineer removes that line and sets aria-pressed=false", linesAfter === linesBefore - 1 && (await first.getAttribute("aria-pressed")) === "false", `${linesBefore} -> ${linesAfter} (${firstName})`);
  await first.click();
  check(V, "legend: showing it again restores the line", (await page.locator('[data-testid="trend-chart"] g[data-series]:not([data-series="team"])').count()) === linesBefore);
  await page.getByRole("button", { name: "Hide all" }).click();
  check(V, "legend: Hide all leaves no engineer line", (await page.locator('[data-testid="trend-chart"] g[data-series]:not([data-series="team"])').count()) === 0);
  await page.getByRole("button", { name: "Show all" }).click();

  // --- table sorting ---
  await page.locator('[data-sort="over"]').click();
  const overs = await tableRows().evaluateAll((trs) => trs.map((tr) => tr.querySelectorAll("td")[3].innerText.trim()));
  const nums = overs.filter((x) => x !== "N/A").map(Number);
  check(V, "sorting by 'Months > 100%' orders descending with N/A last", nums.every((n, i) => i === 0 || nums[i - 1] >= n) && overs.slice(nums.length).every((x) => x === "N/A"), overs.slice(0, 6).join(","));
  check(V, "sorted header says so (aria-sort)", (await page.locator('th[aria-sort="descending"]').count()) === 1);
  await page.locator('[data-sort="over"]').click();
  check(V, "second click reverses", (await page.locator('th[aria-sort="ascending"]').count()) === 1);

  // --- insights ---
  const ins = await page.getByTestId("trend-insights").innerText();
  const best = [...exp.entries()].filter(([, e]) => e.avg !== null).sort((a, b) => b[1].avg - a[1].avg)[0];
  check(V, "insights: highest average = independent calculation", !!best && ins.includes(`${best[0]} · ${best[1].avg}%`), best ? `${best[0]} ${best[1].avg}` : "none");
  check(V, "insights use neutral wording, no performance judgement", /Insufficient data|High recorded utilization|Within available capacity|Available capacity/.test(ins) && !/poor|lazy|inactive|underperform/i.test(ins));

  // --- engineer filter: server-side, whole page, URL ---
  const reqBefore = requests.length;
  await page.getByRole("button", { name: /All engineers/ }).click();
  const pickName = [...exp.entries()].find(([, e]) => e.avg !== null)?.[0] ?? api.members[0].name;
  await page.getByRole("checkbox", { name: pickName, exact: true }).check();
  await page.keyboard.press("Escape");
  check(V, "engineer picker: Escape closes it and returns focus to its button", (await page.getByRole("checkbox", { name: pickName, exact: true }).count()) === 0 && (await page.evaluate(() => document.activeElement?.getAttribute("aria-haspopup"))) === "true");
  await settle();
  check(V, "engineer filter: one request to the server, carrying the id", requests.length === reqBefore + 1 && /engineer=\d+/.test(requests.at(-1)), requests.at(-1));
  check(V, "engineer filter: table shows only that engineer", (await tableRows().count()) === 1 && (await tableRows().first().innerText()).includes(pickName));
  const id = api.members.find((m) => m.name === pickName).id;
  const one = await (await ctx.request.get(apiPath(`year=${YEAR}&tribe=${encodeURIComponent(TRIBE)}&engineer=${id}`))).json();
  check(V, "engineer filter: figure = independent calculation on that engineer's own form", (await avgOf(pickName)) === expectedFor(one).get(pickName).avg);
  check(V, "engineer filter: chart has that one line and no team line", (await page.locator('[data-testid="trend-chart"] g[data-series]').count()) === 1);
  check(V, "engineer filter: the Analisa Beban Kerja members card follows", /1 person employed/.test(await page.locator("#wa-print").innerText()));
  check(V, "URL keeps tab=projects&year and adds engineer", /tab=projects/.test(page.url()) && new RegExp(`year=${YEAR}`).test(page.url()) && page.url().includes(`engineer=${id}`), page.url());
  await page.screenshot({ path: path.join(OUT, `${V}-4-one-engineer.png`) });

  // --- project filter: client side, numerator only ---
  const reqBeforeProject = requests.length;
  const epics = one.projectRows.filter((r) => r.issues.some(known));
  if (epics.length > 0) {
    await page.getByRole("button", { name: "All projects" }).click();
    await page.getByRole("checkbox", { name: epics[0].summary, exact: true }).check();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    check(V, "project filter: no new request (it narrows data already loaded)", requests.length === reqBeforeProject);
    const expP = expectedFor(one, [epics[0].key]);
    check(V, "project filter: the figure = independent calculation with only that epic's issues", (await avgOf(pickName)) === expP.get(pickName).avg, `${await avgOf(pickName)} vs ${expP.get(pickName).avg}`);
    check(V, "project filter: scope line names the project and says capacity is unchanged", /capacity unchanged/.test(await page.getByTestId("trend-scope").innerText()));
    check(V, "project filter: the project table lists only that project", (await page.locator("#wa-print").innerText()).includes(epics[0].summary));
    check(V, "URL carries the project", page.url().includes("project="));
    await page.screenshot({ path: path.join(OUT, `${V}-5-project-filter.png`) });
  } else check(V, "project filter: an epic with known history exists", false);

  // --- reload restores the same filters; clearing restores the overall view ---
  await page.reload({ waitUntil: "networkidle" });
  await settle();
  check(V, "reloading the filtered address restores engineer and project", (await tableRows().count()) === 1 && /capacity unchanged/.test(await page.getByTestId("trend-scope").innerText()));
  const pickers = page.locator('button[aria-haspopup="true"]');
  for (const n of [0, 1]) {
    await pickers.nth(n).click();
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await pickers.nth(n).click(); // closes it
  }
  await settle();
  check(V, "clearing the filters restores the overall view", (await tableRows().count()) === api.members.length && !page.url().includes("engineer=") && !page.url().includes("project=") && /tab=projects/.test(page.url()), page.url());
  check(V, "…and the averages are the same as before filtering", (await allAvgs(exp)).length === 0);

  // --- squad filter ---
  const squadName = api.members.map((m) => m.squad).find(Boolean);
  await page.getByLabel("Squad").selectOption(squadName);
  await settle();
  const squadMembers = api.members.filter((m) => m.squad === squadName).length;
  check(V, `squad filter: table = the squad's members (${squadName})`, (await tableRows().count()) === squadMembers, `${await tableRows().count()} vs ${squadMembers}`);
  check(V, "squad filter: URL keeps tab, year and adds squad", /tab=projects/.test(page.url()) && page.url().includes("squad="));
  await page.getByLabel("Squad").selectOption("");
  await settle();

  // --- year change: all 12 months recomputed, URL follows ---
  const reqYear = requests.length;
  await page.getByLabel(/Project year/).selectOption(String(YEAR - 1));
  await settle();
  check(V, "year change: one request, URL year follows, section says the year", requests.length === reqYear + 1 && page.url().includes(`year=${YEAR - 1}`) && /2025/.test(await page.getByTestId("trend-scope").innerText()));
  check(V, "a finished year has no shaded future months", (await page.locator('[data-testid="trend-chart"] rect[fill="#f1f5f9"]').count()) === 0);
  await page.getByLabel(/Project year/).selectOption(String(YEAR));
  await settle();

  // --- layout: no horizontal overflow, no console errors ---
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(V, "no horizontal overflow of the page", overflow <= 0, `${overflow}px`);
  const svgBox = await page.getByTestId("trend-chart").boundingBox();
  check(V, "the chart fits inside the viewport", !!svgBox && svgBox.x >= 0 && svgBox.x + svgBox.width <= vp.w + 1, JSON.stringify(svgBox));
  await page.screenshot({ path: path.join(OUT, `${V}-6-full.png`), fullPage: true });
  check(V, "no console or page errors", errors.length === 0, errors.slice(0, 2).join(" | "));

  // --- a role without access gets no trend inputs and no section ---
  if (process.env.SUPERVISOR_EMAIL) {
    const sctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h } });
    const l2 = await sctx.request.post(`${BASE}/api/auth/login`, { data: { email: process.env.SUPERVISOR_EMAIL, password: process.env.PASSWORD } });
    if (l2.ok()) {
      const sp = await sctx.newPage();
      await sp.goto(url(), { waitUntil: "networkidle" });
      await sp.getByRole("heading", { name: "Analisa Beban Kerja" }).waitFor({ timeout: 60000 }).catch(() => {});
      const sApi = await (await sctx.request.get(apiPath(`year=${YEAR}&tribe=${encodeURIComponent(TRIBE)}`))).json();
      check(V, "supervisor: no Workload Trend section", (await sp.getByTestId("workload-trend").count()) === 0 && sApi.canViewTrend === false);
      check(V, "supervisor: payload carries no join or leave dates", sApi.members.every((m) => m.firstJoin === "" && m.leaveDates.length === 0));
    } else check(V, "supervisor login", false, String(l2.status()));
    await sctx.close();
  }
  await ctx.close();
}

const browser = await chromium.launch({ headless: true, executablePath: EXE });
try {
  await run(browser, { name: "desktop", w: 1280, h: 900 });
  await run(browser, { name: "mobile", w: 390, h: 844 });
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
