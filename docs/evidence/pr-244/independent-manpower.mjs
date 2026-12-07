// INDEPENDENT re-derivation of man power / Workload % from raw tables + the rules in docs (no imports from src/).
// Inputs taken from the API only: member ids/names, each member's projectHours (the per-person figure the person form also uses), holidays.
import fs from "node:fs";
import cp from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const sql = (q) => JSON.parse(cp.execSync(`psql -h 127.0.0.1 -p 54599 -U postgres -d perfprod -X -At -c "select coalesce(json_agg(t),'[]') from (${q}) t"`, { maxBuffer: 1 << 28 }).toString());
const YEAR = 2026, TODAY = "2026-11-19", H = 8, MEET = 3;
// Reads api-<scope>.json files (saved responses of the Projects API) from this folder; the local copy DB is perfprod on :54599.
const dir = path.dirname(fileURLToPath(import.meta.url));
const apiAll = JSON.parse(fs.readFileSync(dir + "/api-all.json"));
const holidays = new Set(apiAll.holidays);
const wd = (s, e) => { const out = []; for (let d = new Date(s + "T00:00:00Z"); d.toISOString().slice(0, 10) <= e; d.setUTCDate(d.getUTCDate() + 1)) { const w = d.getUTCDay(); if (w && w !== 6) out.push(d.toISOString().slice(0, 10)); } return out; };
const r1 = (n) => Math.round(n * 10) / 10, r2 = (n) => Math.round(n * 100) / 100;
const dim = (m) => new Date(Date.UTC(YEAR, m, 0)).getUTCDate();
function months(join, resign) { // current month counted whole; first/last month prorated
  const end = resign && resign < `${YEAR}-11-30` ? resign : `${YEAR}-11-30`; const start = join && join > `${YEAR}-01-01` ? join : `${YEAR}-01-01`;
  if (start > end) return 12; let t = 0; const sm = +start.slice(5, 7), em = +end.slice(5, 7);
  for (let m = sm; m <= em; m++) { const from = m === sm ? +start.slice(8) : 1, to = m === em ? +end.slice(8) : dim(m); t += (to - from + 1) / dim(m); }
  return Math.max(1, r1(t));
}
const profiles = new Map(sql(`select jira_user_id id, first_join::text fj, resign_date::text rd from workload_analysis_profiles`).map((r) => [r.id, r]));
const merges = sql(`select alias_jira_user_id a, primary_jira_user_id p from workload_person_merges`);
const accounts = (id) => [id, ...merges.filter((m) => m.p === id).map((m) => m.a)];
const leaveRows = sql(`select jira_user_id id, on_date::text d from person_leave_days where on_date between '${YEAR}-01-01' and '${YEAR}-12-31'`);
const leaveOf = (id) => new Set(leaveRows.filter((l) => accounts(id).includes(l.id)).map((l) => l.d));
const calWeekdays = wd(`${YEAR}-01-01`, `${YEAR}-12-31`).length;

function group(api) {
  let manTakenSum = 0, hours = 0;
  const per = [];
  for (const m of api.members) {
    const p = profiles.get(m.id) || {}; const fj = p.fj || "", rd = p.rd || "";
    const planFrom = fj > `${YEAR}-01-01` ? fj : `${YEAR}-01-01`, planTo = rd && rd < `${YEAR}-12-31` ? rd : `${YEAR}-12-31`;
    if (planFrom > planTo) continue;
    const to = planTo < TODAY ? planTo : TODAY;
    const real = wd(planFrom, to), realHol = real.filter((d) => holidays.has(d)), realWork = real.filter((d) => !holidays.has(d));
    const lv = leaveOf(m.id); const L = realWork.filter((d) => lv.has(d)).length;
    const rw = realWork.length - L;
    const mo = months(fj, rd);
    // Documented rule (workHoursRows): the Public holiday row's Taken equals its Expected = the plan window's weekday holidays (whole year, incl. Dec), not just those so far.
    const planHol = wd(planFrom, planTo).filter((d) => holidays.has(d)).length;
    const taken = r1((m.projectHours + rw * MEET + planHol * H + L * H) / Math.max(0.1, mo));
    manTakenSum += taken; hours += m.projectHours;
    per.push({ id: m.id, months: mo, rw, hol: realHol.length, L, taken, appTaken: m.manHoursPerMonth, appMonths: m.months });
  }
  const n = api.members.length;
  const calWork = r1(calWeekdays * H / 12); // included basis, whole-year plan
  const manHours = r2(manTakenSum);
  const manPower = r2(manHours / calWork);
  return { n, perN: per.length, manHours, calWork, manPower, workloadPct: n ? (manPower / n) * 100 : 0, projectHours: r2(hours), subtotal: r1(hours / 11), per };
}
const out = [];
for (const name of [...apiAll.tribes.map((t) => t.name), "__no_tribe__", "all"]) {
  const api = JSON.parse(fs.readFileSync(`${dir}/api-${name}.json`));
  const g = group(api);
  const maxMemberDiff = Math.max(0, ...g.per.map((x) => Math.abs(x.taken - x.appTaken)));
  const monthsMismatch = g.per.filter((x) => x.months !== x.appMonths).length;
  out.push({
    scope: name, members: api.members.length,
    expectedManPower: [api.summary.manPower.expected, api.members.length].join("="),
    manHoursIndep: g.manHours, manHoursApp: api.summary.manHours.taken,
    manPowerIndep: g.manPower, manPowerApp: api.summary.manPower.taken,
    wlPctIndep: +g.workloadPct.toFixed(2), wlPctApp: +((api.summary.manPower.taken / api.members.length) * 100).toFixed(2),
    projHoursIndep: g.projectHours, projHoursApp: api.projectHours,
    subtotalIndep: g.subtotal, subtotalApp: api.projectSubtotal, monthsRunning: api.projectMonths,
    maxMemberManHrDiff: +maxMemberDiff.toFixed(3), monthsMismatch,
  });
}
console.table(out);
// All = tribes + no-tribe additivity
const sum = (k) => out.filter((o) => o.scope !== "all").reduce((s, o) => s + o[k], 0);
const all = out.find((o) => o.scope === "all");
console.log("ADDITIVITY (tribes + no tribe vs all):", ["members", "manHoursApp", "projHoursApp"].map((k) => `${k}: ${r2(sum(k))} vs ${all[k]}`).join(" | "), "| manPowerApp:", r2(sum("manPowerApp")), "vs", all.manPowerApp);
fs.writeFileSync(dir + "/manpower.json", JSON.stringify(out, null, 1));
