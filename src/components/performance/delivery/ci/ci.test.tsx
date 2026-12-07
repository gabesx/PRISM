import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultFilters } from "../prs/shared";
import { Body } from "./CiHealthView";
import { BottleneckTables, CiEvidenceTable, FlakyTable, RepeatedTable, RepoCiTable } from "./CiTables";
import { summarizeCi, type RunInput } from "@/lib/delivery/cicd/engine";

const d = (day: number, h = 0, m = 0) => new Date(Date.UTC(2026, 2, day, h, m));
const cov = (status: "complete" | "none" | "partial") => ({ dataset: "pipelines" as const, status, coveredFrom: d(1), coveredTo: d(16), lastSuccessAt: d(15), itemCount: 3 });
let n = 0;
const run = (o: Partial<RunInput> = {}): RunInput => { const id = ++n; return { id, repositoryId: 1, repository: "org/a", externalId: `r${id}`, attempt: 1, workflow: "CI", headSha: `s${id}`, status: "completed", conclusion: "success", createdAt: d(2, 1), startedAt: d(2, 1, 2), completedAt: d(2, 1, 12), ...o }; };
const pair = (sha: string) => [run({ headSha: sha, conclusion: "failure", createdAt: d(3), startedAt: d(3), completedAt: d(3, 0, 5) }), run({ headSha: sha, createdAt: d(3, 1), startedAt: d(3, 1), completedAt: d(3, 1, 5) })];
const sum = (runs: RunInput[], status: "complete" | "none" | "partial" = "complete") => summarizeCi({ runs, jobs: [], repositories: [{ id: 1, fullName: "org/a" }], coverage: new Map([[1, cov(status)]]), range: { from: d(1), to: d(15) }, asOf: d(16), params: { minSample: 3, minBucketSample: 1 } });
const data = (s: ReturnType<typeof sum>, evidence = false) => ({ summary: s, truncated: false, options: { repositories: [], squads: [] }, restricted: false, capabilities: { evidence } });
const filters = defaultFilters(new Date("2026-03-20T00:00:00Z"));
const good = [run(), run(), run(), run({ conclusion: "failure" }), ...pair("a"), ...pair("b")];

describe("CI/CD health screen", () => {
  it("shows an explicit unavailable state when pipeline coverage is missing", () => {
    const h = renderToStaticMarkup(<Body d={data(sum(good, "none"))} filters={filters} nonce={0} />);
    expect(h).toContain("Pipeline data is unavailable");
    expect(h).toContain("not a sign of healthy pipelines");
    expect(h).not.toContain("Success rate");
  });
  it("renders the overview, trends, bottlenecks, flaky candidates and freshness", () => {
    const h = renderToStaticMarkup(<Body d={data(sum(good))} filters={filters} nonce={0} />);
    for (const t of ["Freshness", "Success rate", "Duration", "Queue time", "Retried runs", "Failures by", "Bottlenecks", "Flaky pipeline candidates", "Repeated failures", "By repository", "Attempt outcomes"]) expect(h).toContain(t);
    expect(h).toContain("only to viewers with evidence access");
    expect(h).toContain('role="img"');
  });
  it("partial coverage shows values with an Incomplete badge", () => {
    const h = renderToStaticMarkup(<Body d={data(sum(good, "partial"))} filters={filters} nonce={0} />);
    expect(h).toContain('data-evidence="incomplete"');
    expect(h).toContain("Partial: 1");
  });
  it("flaky candidates are always labelled a candidate and never a verdict or about tests", () => {
    const s = sum(good);
    const h = renderToStaticMarkup(<FlakyTable rows={s.flaky.candidates} minCommits={2} singleOccurrences={0} />);
    expect(s.flaky.candidates).toHaveLength(1);
    expect(h).toContain("flaky candidate");
    expect(h).toContain("2 commits had a failure and then a success on the same commit");
    expect(h).toContain("says nothing about individual tests");
    expect(h).not.toMatch(/flaky test/i);
  });
  it("empty candidate, repeated-failure and bottleneck lists say so", () => {
    expect(renderToStaticMarkup(<FlakyTable rows={[]} minCommits={2} singleOccurrences={1} />)).toContain("One such commit only".toLowerCase().replace("one", "1 more pipeline has one"));
    expect(renderToStaticMarkup(<RepeatedTable rows={[]} n={3} />)).toContain("3 or more distinct runs");
    expect(renderToStaticMarkup(<BottleneckTables workflows={[]} jobs={[]} queue={[]} />)).toContain("Not enough measured runs");
  });
  it("tables keep table semantics and scroll wrappers; evidence rows carry no author", () => {
    const s = sum(good);
    const h = renderToStaticMarkup(<RepoCiTable rows={s.byRepository} />);
    expect(h).toContain("relative overflow-x-auto");
    expect(h).toContain('<th scope="col"');
    const rows = renderToStaticMarkup(<CiEvidenceTable rows={[{ repositoryId: 1, repository: "org/a", workflow: "CI", runId: "9", attempt: 2, branch: null, event: null, headSha: "abcdef1234567890", status: "completed", conclusion: "failure", outcome: "failed", createdAt: d(2).toISOString(), queueMinutes: 2, durationMinutes: 10 }]} caption="c" />);
    expect(rows).toContain("9 / 2");
    expect(rows).toContain("abcdef1234");
    expect(rows).not.toMatch(/Author/);
  });
  it("evidence viewers get the run table with its loading state", () => {
    expect(renderToStaticMarkup(<Body d={data(sum(good), true)} filters={filters} nonce={0} />)).toContain("Loading pipeline runs");
  });
});
