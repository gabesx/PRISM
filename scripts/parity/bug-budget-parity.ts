/* eslint-disable @typescript-eslint/no-explicit-any -- the Momus modules and the generated fixtures are deliberately untyped in this comparison harness */
// Parity harness: runs MOMUS's real domain code and Performance's port side by side on the same generated fixtures and diffs the results.
//   MOMUS_DIR=/path/to/Momus npx tsx scripts/parity/bug-budget-parity.ts
// Not part of CI (it needs a Momus checkout). Differences that are intentional (documented in docs/bug-budget-dashboard.md) are excluded from the
// comparison on purpose: Date From/To, the Quarter filter, the default-scope filter count, pre-2024 ages, and the extra summary fields.
import * as mine from "../../src/lib/performance/bugBudgetDomain";
import * as mineCost from "../../src/lib/performance/bugBudget";

const MOMUS = process.env.MOMUS_DIR;
if (!MOMUS) throw new Error("Set MOMUS_DIR to a Momus checkout");

async function main() {
  const d = `${MOMUS}/packages/domain/src`;
  const summary = await import(`${d}/budget/summary.ts`);
  const status = await import(`${d}/budget/status.ts`);
  const cost = await import(`${d}/budget/cost.ts`);
  const parse = await import(`${d}/filters/parse.ts`);
  const stats = await import(`${d}/filters/stats.ts`);
  const patches = await import(`${d}/filters/stat-card-patches.ts`);
  const badges = await import(`${d}/badges/colors.ts`);
  const csv = await import(`${d}/export/csv-export.ts`);
  const defaults = await import(`${d}/constants/defaults.ts`);

  // deterministic PRNG
  let seed = 20261112;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];

  const PRIOS = ["Highest", "High", "Medium", "Low", "Lowest", "highest", "Normal", null, "", "CRITICAL"];
  const SEVS = ["Critical", "Major", "Moderate", "Minor", "Low", "critical", "Weird", null];
  const TYPES = ["Bug", "Defect", "Defect Task", "Defect Sub-task", "Task", "Story"];
  const STATUSES = ["To Do", "In Progress", "Done", "TESTING", "Waiting for test", "Closed", "Backlog", "REJECTED", "Dropped"];
  const CATS = ["To Do", "In Progress", "Done", null];
  const PROJECTS = ["AL", "AO", "OD", "CSE", "FIN", "OPK", "OPUS", "GROWPAY", "ZZ"];
  const NAMES = ["Rina", "Bob", "Tessa", "Zed", null];
  const mkRow = (i: number) => {
    const type = pick(TYPES);
    const year = pick([2024, 2025, 2026]);
    const cat = pick(CATS);
    return {
      jira_key: `${pick(PROJECTS)}-${i}`, project: "", summary: `Issue ${i} ${pick(["cart", "pay", "login", "ship"])}`, priority: pick(PRIOS), severity_issue: pick(SEVS), status: pick(STATUSES),
      reporter: pick(NAMES), created_date: `${year}-${String(1 + Math.floor(rnd() * 12)).padStart(2, "0")}-${String(1 + Math.floor(rnd() * 27)).padStart(2, "0")}T03:00:00.000Z`,
      defect_age_days: rnd() < 0.15 ? null : Math.floor(rnd() * 150), is_open: cat === null ? true : cat !== "Done", final_issue_type: type, issue_type: type, created_year: year, quarter: null,
      epic_name: rnd() < 0.4 ? "Epic" : null, parent: rnd() < 0.3 ? "P-1" : null, status_category: cat, assignee_final: pick(NAMES), tested_by: pick(NAMES), tester_assignee: null, owner: null,
      ac_related_labels: pick([[], [], ["ac-related"], ["non-ac-related"], ["ac-related-inferred"], ["non-ac-related-inferred"]]), labels: [], service_feature: null, story_points: null, end_date: null,
      resolved_date: null, updated_at: null,
    } as any;
  };
  const rows = Array.from({ length: 600 }, (_, i) => mkRow(i + 1)).map((r) => ({ ...r, project: r.jira_key.split("-")[0] }));
  const groups = { bug: [...defaults.BUG_GROUP_TYPES], defect: [...defaults.DEFECT_GROUP_TYPES] };

  const results: { area: string; cases: number; mismatches: number; first?: string }[] = [];
  const record = (area: string, cases: number, bad: string[]) => { results.push({ area, cases, mismatches: bad.length, first: bad[0] }); };
  const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  // 1. cost formula: every priority x severity, default and random multipliers
  {
    const bad: string[] = []; let n = 0;
    for (let t = 0; t < 40; t++) {
      const m = t === 0
        ? { priority: defaults.DEFAULT_PRIORITY_MULTIPLIERS, severity: defaults.DEFAULT_SEVERITY_MULTIPLIERS }
        : { priority: Object.fromEntries(["highest", "high", "medium", "low", "lowest"].map((k) => [k, Math.round((0.1 + rnd() * 999) * 100) / 100])), severity: Object.fromEntries(["critical", "major", "moderate", "minor", "low"].map((k) => [k, Math.round((0.1 + rnd() * 999) * 100) / 100])) };
      for (const p of PRIOS) for (const s of SEVS) { n++; if (cost.calculateCost(p, s, m) !== mineCost.calculateCost(p, s, m)) bad.push(`${p}/${s}`); }
    }
    record("cost formula (priority x severity, defaults and random weights)", n, bad);
  }
  // 2. defaults
  record("default multipliers and default budget", 3, [eq(defaults.DEFAULT_PRIORITY_MULTIPLIERS, mineCost.DEFAULT_PRIORITY_MULTIPLIERS), eq(defaults.DEFAULT_SEVERITY_MULTIPLIERS, mineCost.DEFAULT_SEVERITY_MULTIPLIERS), defaults.DEFAULT_BUDGET === mineCost.DEFAULT_BUDGET].filter((ok) => !ok).map(() => "defaults differ"));
  // 3. budget metrics + traffic light
  {
    const bad: string[] = []; let n = 0;
    for (let b = 0; b <= 400; b += 12.5) for (let c = 0; c <= 500; c += 7.25) { n++; if (!eq(status.computeBudgetMetrics(b, c), mine.computeBudgetMetrics(b, c))) bad.push(`${b}/${c}`); }
    for (let r = 0; r <= 120; r += 0.5) { n++; if (!eq(status.getBudgetStatus(r), mine.getBudgetStatus(r))) bad.push(`remaining ${r}`); }
    record("budget metrics (remaining, usage %) and traffic-light thresholds", n, bad);
  }
  // 4. summaries on random configs
  {
    const bad: string[] = []; let n = 0;
    for (let t = 0; t < 60; t++) {
      const mappings: Record<string, string> = {}; const budgets: Record<string, number> = {};
      for (const p of PROJECTS) if (rnd() < 0.7) mappings[p] = pick(["Ops", "Commerce", "Finance", "SWAT", p]);
      for (const nme of ["Ops", "Commerce", "Finance", "SWAT"]) if (rnd() < 0.7) budgets[nme] = pick([0, 50, 100, 150, 200]);
      const config = { multipliers: { priority: defaults.DEFAULT_PRIORITY_MULTIPLIERS, severity: defaults.DEFAULT_SEVERITY_MULTIPLIERS }, projectMappings: mappings, projectBudgets: budgets, defaultBudget: 100 };
      const year = pick([null, 2024, 2025, 2026]); const excl = rnd() < 0.5 ? [pick(STATUSES)] : null;
      const strip = (ps: any[]) => ps.map((p: any) => { const c = { ...p }; delete c.mapped; delete c.budget_configured; return c; }); // the two fields Performance adds
      n++; if (!eq(summary.buildOpenBugSummary(rows, PROJECTS, config, year, excl), strip(mine.buildOpenBugSummary(rows, PROJECTS, config, groups, year, excl)))) bad.push(`bug t=${t}`);
      n++; if (!eq(summary.buildOpenDefectSummary(rows, config, year, excl), strip(mine.buildOpenDefectSummary(rows, config, groups, year, excl)))) bad.push(`defect t=${t}`);
    }
    record("Open Bug / Open Defect summaries (budgets, mappings, year, excluded statuses, ordering)", n, bad);
  }
  // 5. stats
  {
    const bad: string[] = []; let n = 0;
    for (let t = 0; t < 80; t++) {
      const subset = rows.filter(() => rnd() < 0.5);
      const now = "2026-06-15T00:00:00.000Z";
      n++; if (!eq(stats.computeStats(subset, now), mine.computeStats(subset, now, groups))) bad.push(`subset ${t}`);
    }
    record("dashboard stats and severity breakdown", n, bad);
  }
  // 6. filters: parse + apply + sort + paging, excluding the intentional differences
  {
    const bad: string[] = []; let n = 0;
    const randomParams = () => {
      const p: Record<string, unknown> = {};
      if (rnd() < 0.25) p.project = pick(PROJECTS); if (rnd() < 0.2) p.status = pick(STATUSES); if (rnd() < 0.2) p.reporter = pick(["Rina", "Bob", "Zed"]);
      if (rnd() < 0.3) p.year = pick([2024, 2025, 2026, "all"]); if (rnd() < 0.15) p.issue_type = pick(TYPES); if (rnd() < 0.3) p.status_category = pick(["todo", "in_progress", "done"]);
      if (rnd() < 0.25) p.not_done = "1"; if (rnd() < 0.25) p.issue_type_group = pick(["bug", "defect"]); if (rnd() < 0.2) p.assignee = pick(["ri", "bo", "ZE"]);
      if (rnd() < 0.25) p.ac_related = pick(["ac_related", "non_ac_related"]); if (rnd() < 0.2) p.q = pick(["cart", "al-1", "rina", "  PAY "]);
      if (rnd() < 0.2) p.age_min = pick([0, 7, 30, 121]); if (rnd() < 0.2) p.age_max = pick([6, 30, 120]); if (rnd() < 0.2) p.open_critical_major = "1";
      if (rnd() < 0.15) p.show_all = "1"; if (rnd() < 0.2) p.sort = pick(["created_date", "project", "defect_age_days", "severity_issue", "priority", "assignee_final", "summary", "bogus"]);
      if (rnd() < 0.3) p.direction = pick(["asc", "desc"]); if (rnd() < 0.3) p.per_page = pick([25, 50, 100, "all", 7]); if (rnd() < 0.3) p.page = pick([1, 2, 3, -1]);
      return p;
    };
    for (let t = 0; t < 600; t++) {
      const params = randomParams(); n++;
      const a = parse.parseBugBudgetFilters(params);
      const b = mine.parseBugBudgetFilters(params as any, groups);
      const pa = { sort: a.sort, direction: a.direction, page: a.page, perPage: a.perPage, perPageCapped: a.perPageCapped };
      const pb = { sort: b.sort, direction: b.direction, page: b.page, perPage: b.perPage, perPageCapped: b.perPageCapped };
      if (!eq(pa, pb)) { bad.push(`parse ${JSON.stringify(params)}`); continue; }
      const ka = parse.applyFilters(rows, a).map((r: any) => r.jira_key);
      const kb = mine.applyFilters(rows, b).map((r) => r.jira_key);
      if (!eq(ka, kb)) bad.push(`filter ${JSON.stringify(params)}`);
      // Momus sorts inline in the repository: reproduce its comparator
      const sortA = (x: any[]) => [...x].sort((p1, p2) => { const av = p1[a.sort] ?? ""; const bv = p2[a.sort] ?? ""; if (av === bv) return 0; const cmp = av > bv ? 1 : -1; return a.direction === "asc" ? cmp : -cmp; });
      if (!eq(sortA(parse.applyFilters(rows, a)).map((r: any) => r.jira_key), mine.sortRows(mine.applyFilters(rows, b), b).map((r) => r.jira_key))) bad.push(`sort ${JSON.stringify(params)}`);
    }
    record("filters + search + sorting + paging parameters (600 random combinations)", n, bad);
  }
  // 7. stat-card drill-down patches
  {
    const bad: string[] = []; let n = 0;
    for (let t = 0; t < 100; t++) for (const card of ["total", "open", "closed", "critical", "recent"] as const) {
      const st: Record<string, string | undefined> = { project: rnd() < 0.5 ? "AL" : undefined, page: String(1 + Math.floor(rnd() * 5)), not_done: rnd() < 0.5 ? "1" : undefined, status_category: rnd() < 0.3 ? "done" : undefined, date_from: rnd() < 0.3 ? "2020-01-01" : undefined, open_critical_major: rnd() < 0.3 ? "1" : undefined, sort: "project" };
      const now = `2026-${String(1 + Math.floor(rnd() * 12)).padStart(2, "0")}-${String(1 + Math.floor(rnd() * 27)).padStart(2, "0")}T${String(Math.floor(rnd() * 24)).padStart(2, "0")}:00:00.000Z`;
      n++; if (!eq(JSON.parse(JSON.stringify(patches.applyStatCardPatch(st, card, now))), JSON.parse(JSON.stringify(mine.applyStatCardPatch(st, card, now))))) bad.push(`${card} ${now}`);
    }
    record("stat-card drill-down patches (incl. the 30-day Jakarta boundary)", n, bad);
  }
  // 8. badge colours
  {
    const bad: string[] = []; let n = 0;
    for (const v of [...PRIOS, ...SEVS, ...STATUSES, "open", "Open", "resolved"]) { n += 3; if (badges.priorityColor(v) !== mine.priorityColor(v)) bad.push(`priority ${v}`); if (badges.severityColor(v) !== mine.severityColor(v)) bad.push(`severity ${v}`); if (badges.statusColor(v) !== mine.statusColor(v)) bad.push(`status ${v}`); }
    for (let a = -2; a <= 130; a++) { n++; if (badges.ageBadgeColor(a) !== mine.ageBadgeColor(a)) bad.push(`age ${a}`); }
    record("badge colours (status, priority, severity, age scale)", n, bad);
  }
  // 9. CSV (rows where the columns Performance does not store are empty)
  {
    const bad: string[] = []; let n = 0;
    const m = { priority: defaults.DEFAULT_PRIORITY_MULTIPLIERS, severity: defaults.DEFAULT_SEVERITY_MULTIPLIERS };
    for (let t = 0; t < 30; t++) {
      const subset = rows.filter(() => rnd() < 0.1).map((r: any) => ({ ...r, summary: rnd() < 0.3 ? `He said "hi", twice ${r.jira_key}` : r.summary, labels: rnd() < 0.3 ? ["a", "b"] : [], quarter: `Q${1 + Math.floor(rnd() * 4)} ${r.created_year}`, end_date: rnd() < 0.5 ? "2026-04-01T10:00:00.000Z" : null, resolved_date: rnd() < 0.5 ? "2026-04-02T10:00:00.000Z" : null }));
      n++; if (csv.buildBugBudgetCsv(subset, m) !== mine.buildBugBudgetCsv(subset, m)) bad.push(`csv ${t}`);
    }
    record("CSV export (headers, column order, escaping, dates, Bug Cost)", n, bad);
  }

  console.log("\nPARITY (Momus domain code vs Performance port, identical fixtures)\n");
  let cases = 0; let mismatches = 0;
  for (const r of results) { cases += r.cases; mismatches += r.mismatches; console.log(`${r.mismatches === 0 ? "MATCH   " : "MISMATCH"}  ${String(r.cases).padStart(6)} cases  ${r.area}${r.first ? `\n          first: ${r.first.slice(0, 200)}` : ""}`); }
  console.log(`\nTOTAL ${cases} comparisons, ${mismatches} mismatches`);
  process.exit(mismatches ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
