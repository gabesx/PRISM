import { describe, expect, it } from "vitest";
import { ACCEPTED, evaluateAudit, parseAuditOutput, runGate, type AuditReport } from "./auditGate";

const url = (id: string) => `https://github.com/advisories/${id}`;
// The real shape: prisma -> @prisma/config -> deepmerge-ts (advisory)
const prismaChain = (advisory = "GHSA-ggr8-5vv4-36mx", severity = "high"): AuditReport => ({
  vulnerabilities: {
    prisma: { name: "prisma", severity, via: ["@prisma/config"] },
    "@prisma/config": { name: "@prisma/config", severity, via: ["deepmerge-ts"] },
    "deepmerge-ts": { name: "deepmerge-ts", severity, via: [{ name: "deepmerge-ts", url: url(advisory), severity }] },
  },
});

const today = "2026-10-26";

// What `npm audit --omit=dev` reports today: @prisma/config now has two advisories behind it.
const EFFECT = "GHSA-7589-6fvf-x4pw";
const currentChain = (over: { effectAdvisory?: string; effectPackage?: string; extraVia?: AuditReport["vulnerabilities"] } = {}): AuditReport => ({
  vulnerabilities: {
    prisma: { name: "prisma", severity: "high", via: ["@prisma/config"] },
    "@prisma/config": { name: "@prisma/config", severity: "high", via: ["deepmerge-ts", "effect"] },
    "deepmerge-ts": { name: "deepmerge-ts", severity: "high", via: [{ name: "deepmerge-ts", url: url("GHSA-ggr8-5vv4-36mx"), severity: "high" }] },
    effect: { name: "effect", severity: "high", via: [{ name: over.effectPackage ?? "effect", url: url(over.effectAdvisory ?? EFFECT), severity: "high" }] },
    ...over.extraVia,
  },
});

describe("audit gate", () => {
  it("accepts exactly the documented advisory, through the whole dependency chain", () => {
    const { failures, allowed } = evaluateAudit(prismaChain(), today);
    expect(failures).toEqual([]);
    expect(allowed.map((f) => f.package).sort()).toEqual(["@prisma/config", "deepmerge-ts", "prisma"]);
  });

  it("fails an unrelated high advisory on the same package", () => {
    const { failures } = evaluateAudit(prismaChain("GHSA-aaaa-bbbb-cccc"), today);
    expect(failures.map((f) => f.package).sort()).toEqual(["@prisma/config", "deepmerge-ts", "prisma"]);
    expect(failures[0].reason).toMatch(/not an accepted exception/);
  });

  it("fails a high finding in any other package", () => {
    const report: AuditReport = {
      vulnerabilities: { lodash: { name: "lodash", severity: "high", via: [{ name: "lodash", url: url("GHSA-1111-2222-3333"), severity: "high" }] } },
    };
    expect(evaluateAudit(report, today).failures.map((f) => f.package)).toEqual(["lodash"]);
  });

  it("fails when the accepted advisory is on a different package than the one accepted", () => {
    const report: AuditReport = {
      vulnerabilities: { other: { name: "other", severity: "high", via: [{ name: "other", url: url("GHSA-ggr8-5vv4-36mx"), severity: "high" }] } },
    };
    expect(evaluateAudit(report, today).failures).toHaveLength(1);
  });

  it("fails a chain that mixes the accepted advisory with another one", () => {
    const report = prismaChain();
    report.vulnerabilities!["@prisma/config"].via.push({ name: "x", url: url("GHSA-9999-9999-9999"), severity: "high" });
    expect(evaluateAudit(report, today).failures.map((f) => f.package)).toEqual(expect.arrayContaining(["@prisma/config", "prisma"]));
  });

  it("stops accepting the advisory after its review date", () => {
    const { failures } = evaluateAudit(prismaChain(), "2027-01-26");
    expect(failures).toHaveLength(3);
    expect(failures[0].reason).toMatch(/expired on 2027-01-25/);
    expect(evaluateAudit(prismaChain(), "2027-01-25").failures).toEqual([]); // the review date itself still counts
  });

  describe("effect exception (GHSA-7589-6fvf-x4pw)", () => {
    it("accepts the current real audit shape: both documented advisories, through the whole chain", () => {
      const { failures, allowed } = evaluateAudit(currentChain(), today);
      expect(failures).toEqual([]);
      expect(allowed.map((f) => f.package).sort()).toEqual(["@prisma/config", "deepmerge-ts", "effect", "prisma"]);
    });

    it("does not cover a different advisory on effect", () => {
      const { failures } = evaluateAudit(currentChain({ effectAdvisory: "GHSA-aaaa-bbbb-cccc" }), today);
      expect(failures.map((f) => f.package).sort()).toEqual(["@prisma/config", "effect", "prisma"]);
      expect(failures.every((f) => /not an accepted exception/.test(f.reason))).toBe(true);
    });

    it("does not cover the same advisory on another package", () => {
      const report: AuditReport = { vulnerabilities: { other: { name: "other", severity: "high", via: [{ name: "other", url: url(EFFECT), severity: "high" }] } } };
      expect(evaluateAudit(report, today).failures.map((f) => f.package)).toEqual(["other"]);
    });

    it("does not let a third advisory ride along behind @prisma/config", () => {
      const report = currentChain();
      report.vulnerabilities!["@prisma/config"].via.push({ name: "x", url: url("GHSA-9999-9999-9999"), severity: "high" });
      expect(evaluateAudit(report, today).failures.map((f) => f.package).sort()).toEqual(["@prisma/config", "prisma"]);
    });

    it("does not suppress an unrelated finding reported next to it", () => {
      const extra = { lodash: { name: "lodash", severity: "high", via: [{ name: "lodash", url: url("GHSA-1111-2222-3333"), severity: "high" }] } };
      expect(evaluateAudit(currentChain({ extraVia: extra }), today).failures.map((f) => f.package)).toEqual(["lodash"]);
    });

    it("expires on its own date (2026-12-20), earlier than the deepmerge-ts exception, which keeps applying", () => {
      expect(evaluateAudit(currentChain(), "2026-12-20").failures).toEqual([]); // the review date itself still counts
      const { failures, allowed } = evaluateAudit(currentChain(), "2026-12-21");
      expect(failures.map((f) => f.package).sort()).toEqual(["@prisma/config", "effect", "prisma"]);
      expect(failures.find((f) => f.package === "effect")!.reason).toMatch(/expired on 2026-12-20/);
      expect(allowed.map((f) => f.package)).toEqual(["deepmerge-ts"]);
    });

    it("is never later than the 2027-01-25 ceiling, and is never accepted as critical", () => {
      expect(ACCEPTED.find((a) => a.advisory === EFFECT)!.reviewBy <= "2027-01-25").toBe(true);
      const critical = currentChain();
      critical.vulnerabilities!.effect.severity = "critical";
      expect(evaluateAudit(critical, today).failures.map((f) => f.package)).toContain("effect");
    });

    it("the whole gate passes the real report with exactly two accepted advisories, and fails once expired", () => {
      const stdout = JSON.stringify({ auditReportVersion: 2, ...currentChain(), metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 4, critical: 0, total: 4 } } });
      const out = runGate({ stdout, stderr: "" }, today);
      expect(out.exitCode).toBe(0);
      expect(out.lines.join("\n")).toMatch(/audit gate passed \(4 accepted/);
      expect(runGate({ stdout, stderr: "" }, "2026-12-21").exitCode).toBe(1);
    });
  });

  it("never accepts a critical finding, even for an accepted advisory id", () => {
    expect(evaluateAudit(prismaChain("GHSA-ggr8-5vv4-36mx", "critical"), today).failures).toHaveLength(3);
  });

  it("ignores moderate and low findings, and an empty report passes", () => {
    const report: AuditReport = { vulnerabilities: { a: { name: "a", severity: "moderate", via: [] }, b: { name: "b", severity: "low", via: [] } } };
    expect(evaluateAudit(report, today)).toEqual({ failures: [], allowed: [] });
    expect(evaluateAudit({}, today)).toEqual({ failures: [], allowed: [] });
  });

  it("fails a high finding whose advisory cannot be identified", () => {
    const report: AuditReport = { vulnerabilities: { odd: { name: "odd", severity: "high", via: [] } } };
    expect(evaluateAudit(report, today).failures).toHaveLength(1);
  });

  it("every accepted entry names an advisory, a package and a valid review date", () => {
    for (const a of ACCEPTED) {
      expect(a.advisory).toMatch(/^GHSA-/);
      expect(a.package).toBeTruthy();
      expect(a.reviewBy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

// What npm actually printed, for each way an audit can go wrong.
const real = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: prismaChain().vulnerabilities,
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 3, critical: 0, total: 3 } },
    ...over,
  });
const clean = JSON.stringify({ auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } } });
const gate = (stdout: string, extra: { stderr?: string; spawnError?: Error | null } = {}) => runGate({ stdout, stderr: extra.stderr ?? "", spawnError: extra.spawnError }, today);

describe("the audit gate cannot pass without a real report", () => {
  it("passes a clean report and the documented exception", () => {
    expect(gate(clean).exitCode).toBe(0);
    const out = gate(real());
    expect(out.exitCode).toBe(0);
    expect(out.lines.join("\n")).toMatch(/audit gate passed \(3 accepted/);
  });

  it.each([
    ["an empty reply", ""],
    ["plain text", "npm ERR! something broke"],
    ["HTML from a captive portal or proxy", "<html><body>Sign in to continue</body></html>"],
    ["JSON null", "null"],
    ["an array", "[]"],
    ["an empty object", "{}"],
    ["a report without a version", JSON.stringify({ vulnerabilities: {}, metadata: { vulnerabilities: {} } })],
    ["a report without findings or metadata", JSON.stringify({ auditReportVersion: 2 })],
  ])("fails closed on %s", (_label, stdout) => {
    const out = gate(stdout);
    expect(out.exitCode).toBe(1);
    expect(out.lines[0]).toMatch(/::error::/);
  });

  it("fails on npm's own error object (what an unreachable registry produces)", () => {
    const out = gate(JSON.stringify({ message: "request to https://registry.npmjs.org failed", error: { code: "ENOTFOUND", summary: "getaddrinfo ENOTFOUND registry.npmjs.org" } }), { stderr: "npm error audit endpoint returned an error" });
    expect(out.exitCode).toBe(1);
    expect(out.lines.join("\n")).toMatch(/ENOTFOUND/);
  });

  it("fails when npm could not even be started", () => {
    expect(gate("", { spawnError: new Error("spawn npm ENOENT") }).exitCode).toBe(1);
  });

  it("fails when the severity counts and the listed findings disagree (a truncated or partial report)", () => {
    const out = gate(real({ vulnerabilities: {} }));
    expect(out.exitCode).toBe(1);
    expect(out.lines[0]).toMatch(/counts 3 high finding\(s\) but lists 0/);
    expect(parseAuditOutput(real({ metadata: { vulnerabilities: { high: 0, critical: 1 } } })).ok).toBe(false);
  });

  it("fails an unrelated high advisory, and an expired exception, through the whole gate", () => {
    const other = JSON.stringify({
      auditReportVersion: 2,
      vulnerabilities: { lodash: { name: "lodash", severity: "high", via: [{ name: "lodash", url: url("GHSA-1111-2222-3333"), severity: "high" }] } },
      metadata: { vulnerabilities: { high: 1, critical: 0 } },
    });
    expect(gate(other).exitCode).toBe(1);
    expect(runGate({ stdout: real(), stderr: "" }, "2027-02-01").exitCode).toBe(1);
  });
});

