import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Organisation-wide risk evaluation as an explicit system operation, for Phase 4 (/risks/evaluate) and Phase 6 (/quality/release/evaluate):
 * the capability gate comes first, the evaluation reads organisation-wide ONLY on the persist path, initiation is audited before anything is evaluated,
 * a restricted initiator gets counts only, and nothing about the initiator's own visibility changes. Only the data layer is replaced.
 */
const audits: Array<{ action: string; userId: number; details: string }> = [];
let auditFails = false;
vi.mock("@/lib/db", () => ({ prisma: { auditLog: { create: async ({ data }: { data: { action: string; userId: number; details: string } }) => { if (auditFails) throw new Error("audit down"); audits.push(data); } } } }));

type Ctx = { visibleIds: number[] | null; restricted: boolean; people: unknown[]; cfg: object; perf: object; user?: unknown };
let viewerCtx: Ctx = { visibleIds: [1], restricted: true, people: [], cfg: {}, perf: {} };
const user = { current: { id: 5, role: "admin", extraPermissions: null as string | null } };
const calls = { evaluateCtx: [] as Ctx[], persistActor: [] as Array<{ restricted: boolean }>, orgCtxBuilt: 0, orgScopeBuilt: 0, qualityInputsScope: [] as Array<{ restricted: boolean; reportsVisible: boolean }>, qualityPersistScope: [] as Array<{ restricted: boolean }> };

vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => user.current, hasPermission: () => true }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => true, setSetting: vi.fn() }));
vi.mock("@/lib/capacity/gate", async (o) => ({
  ...(await o<typeof import("@/lib/capacity/gate")>()),
  gate: async () => ({ ok: true, user: user.current, ctx: viewerCtx }),
}));
vi.mock("@/lib/capacity/load", async (o) => ({
  ...(await o<typeof import("@/lib/capacity/load")>()),
  organisationPlanningContext: async () => { calls.orgCtxBuilt++; return { visibleIds: null, restricted: false, people: [{ id: 1 }, { id: 2 }], cfg: {}, perf: {} }; },
}));
const RISK_CFG = { rules: { excessive_wip: { enabled: true, threshold: 3 }, aging_blocked_work: { enabled: false, threshold: 5 } } };
const FINDINGS = [{ ruleId: "excessive_wip", status: "breached", scope: { type: "squad", name: "Hidden Squad" } }, { ruleId: "excessive_wip", status: "ok", scope: { type: "squad", name: "Other" } }, { ruleId: "aging_blocked_work", status: "unknown", scope: { type: "squad", name: "Third" } }];
vi.mock("@/lib/risks/run", async (o) => ({
  ...(await o<typeof import("@/lib/risks/run")>()),
  loadRiskConfig: async () => RISK_CFG,
  evaluateSquads: async (ctx: Ctx) => { calls.evaluateCtx.push(ctx); return FINDINGS; },
}));
vi.mock("@/lib/risks/store", async (o) => ({
  ...(await o<typeof import("@/lib/risks/store")>()),
  persistFindings: async (actor: { restricted: boolean }) => { calls.persistActor.push(actor); return { raised: 1, updated: 0, resolved: 0, unchanged: 2 }; },
}));
// Phase 6
vi.mock("@/lib/quality/gate", async (o) => ({
  ...(await o<typeof import("@/lib/quality/gate")>()),
  qualityGate: async () => ({ ok: true, user: user.current, scope: { jira: { allowed: [1], squads: [] }, restricted: viewerCtx.restricted, reportsVisible: !viewerCtx.restricted } }),
}));
const QCFG = { rules: { quality_missing_qa_signoff: { enabled: true, threshold: 1, severity: "warning", minSample: 1 } } };
vi.mock("@/lib/quality/rules/store", async (o) => ({
  ...(await o<typeof import("@/lib/quality/rules/store")>()),
  loadQualityConfig: async () => QCFG,
  persistQualityFindings: async (_u: unknown, scope: { restricted: boolean }) => { calls.qualityPersistScope.push(scope); return { raised: 2, updated: 0, resolved: 0, unchanged: 0 }; },
}));
vi.mock("@/lib/quality/rules/load", () => ({ loadRuleInputs: async (scope: { restricted: boolean; reportsVisible: boolean }) => { calls.qualityInputsScope.push(scope); return { releases: [{ id: 1 }, { id: 2 }], truncated: false }; } }));
vi.mock("@/lib/quality/rules/engine", async (o) => ({
  ...(await o<typeof import("@/lib/quality/rules/engine")>()),
  evaluateQualityRules: () => [{ ruleId: "quality_missing_qa_signoff", status: "breached", scope: { type: "release", name: "SECRET: Release 9" }, evidence: { issueKeys: ["X-1"], facts: { releaseId: 9 } } }],
  summarizeFindings: () => ({ enabledRules: 1, breached: 1, approaching: 0, ok: 0, unknown: 0 }),
}));

const post = (path: string, body: unknown) => new NextRequest(`http://localhost/api/performance/${path}`, { method: "POST", body: JSON.stringify(body) });
const P4 = () => import("./risks/evaluate/route");
const P6 = () => import("./quality/release/evaluate/route");

beforeEach(() => {
  audits.length = 0; auditFails = false;
  Object.assign(calls, { evaluateCtx: [], persistActor: [], orgCtxBuilt: 0, orgScopeBuilt: 0, qualityInputsScope: [], qualityPersistScope: [] });
  viewerCtx = { visibleIds: [1], restricted: true, people: [], cfg: {}, perf: {} };
  user.current = { id: 5, role: "admin", extraPermissions: null };
});

describe("Phase 4 risk evaluation", () => {
  it("a RESTRICTED admin persisting: evaluated organisation-wide, persisted as a system actor, audited, and given COUNTS only", async () => {
    const res = await (await P4()).POST(post("risks/evaluate", { persist: true }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(calls.orgCtxBuilt).toBe(1);
    expect(calls.evaluateCtx).toHaveLength(1);
    expect(calls.evaluateCtx[0].visibleIds).toBeNull(); // organisation-wide, not the initiator's [1]
    expect(calls.persistActor).toEqual([expect.objectContaining({ restricted: false })]); // persisted as the organisation-wide system actor
    expect(body.scope).toBe("organisation");
    expect(body.persisted).toEqual({ raised: 1, updated: 0, resolved: 0, unchanged: 2 });
    expect(body.evaluated).toEqual({ total: 3, breached: 1, approaching: 0, ok: 1, unknown: 1 });
    expect(body.findings).toBeUndefined(); // no cross-squad leakage to a restricted initiator
    expect(JSON.stringify(body)).not.toContain("Hidden Squad");
    expect(audits.map((a) => a.action)).toEqual(["risks.evaluation_started", "risks.evaluation_persisted"]);
    const started = JSON.parse(audits[0].details);
    expect(started).toMatchObject({ scope: "organisation", initiatorRestricted: true, enabledRules: ["excessive_wip"] });
    expect(started.configFingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(audits[0].userId).toBe(5);
  });
  it("an UNRESTRICTED admin persisting also sees the findings they are entitled to", async () => {
    viewerCtx = { visibleIds: null, restricted: false, people: [], cfg: {}, perf: {} };
    const body = await (await (await P4()).POST(post("risks/evaluate", { persist: true }))).json();
    expect(body.findings).toHaveLength(3);
  });
  it("a viewer without risks.manage is refused BEFORE any organisation-wide read or audit", async () => {
    user.current = { id: 6, role: "supervisor", extraPermissions: null };
    const res = await (await P4()).POST(post("risks/evaluate", { persist: true }));
    expect(res.status).toBe(403);
    expect(calls.orgCtxBuilt).toBe(0);
    expect(calls.evaluateCtx).toEqual([]);
    expect(calls.persistActor).toEqual([]);
    expect(audits).toEqual([]);
  });
  it("preview is unchanged: the initiator's own scoped context, nothing persisted, nothing audited, organisation context never built", async () => {
    const body = await (await (await P4()).POST(post("risks/evaluate", {}))).json();
    expect(body).toMatchObject({ preview: true, persisted: null, restricted: true });
    expect(calls.evaluateCtx[0]).toBe(viewerCtx);
    expect(calls.orgCtxBuilt).toBe(0);
    expect(calls.persistActor).toEqual([]);
    expect(audits).toEqual([]);
  });
  it("fails closed: if the initiation cannot be audited nothing is evaluated or stored", async () => {
    auditFails = true;
    const res = await (await P4()).POST(post("risks/evaluate", { persist: true }));
    expect(res.status).toBe(500);
    expect(calls.evaluateCtx).toEqual([]);
    expect(calls.persistActor).toEqual([]);
  });
  it("running it does not change the initiator's own visibility (the gate context object is untouched)", async () => {
    const before = JSON.stringify(viewerCtx);
    await (await P4()).POST(post("risks/evaluate", { persist: true }));
    expect(JSON.stringify(viewerCtx)).toBe(before);
    expect(viewerCtx.restricted).toBe(true);
  });
});

describe("Phase 6 quality risk evaluation", () => {
  it("a RESTRICTED initiator persisting: organisation-wide inputs and persistence, audited, COUNTS only (no findings, evidence or release names)", async () => {
    const res = await (await P6()).POST(post("quality/release/evaluate", { persist: true }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(calls.qualityInputsScope).toEqual([expect.objectContaining({ restricted: false, reportsVisible: true })]);
    expect(calls.qualityPersistScope).toEqual([expect.objectContaining({ restricted: false })]);
    expect(body.scope).toBe("organisation");
    expect(body.persisted).toEqual({ raised: 2, updated: 0, resolved: 0, unchanged: 0 });
    expect(body.findings).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/SECRET|X-1/);
    expect(audits.map((a) => a.action)).toEqual(["quality_risks.evaluation_started", "quality_risks.evaluation_persisted"]);
    expect(JSON.parse(audits[0].details)).toMatchObject({ scope: "organisation", initiatorRestricted: true, enabledRules: ["quality_missing_qa_signoff"] });
  });
  it("an UNRESTRICTED initiator also receives the findings", async () => {
    viewerCtx = { visibleIds: null, restricted: false, people: [], cfg: {}, perf: {} };
    const body = await (await (await P6()).POST(post("quality/release/evaluate", { persist: true }))).json();
    expect(body.findings).toHaveLength(1);
  });
  it("a viewer without quality.manage_risks is refused before any organisation-wide read or audit", async () => {
    user.current = { id: 6, role: "supervisor", extraPermissions: null };
    const res = await (await P6()).POST(post("quality/release/evaluate", { persist: true }));
    expect(res.status).toBe(403);
    expect(calls.qualityInputsScope).toEqual([]);
    expect(calls.qualityPersistScope).toEqual([]);
    expect(audits).toEqual([]);
  });
  it("preview is unchanged: scoped inputs, nothing persisted or audited", async () => {
    const body = await (await (await P6()).POST(post("quality/release/evaluate", {}))).json();
    expect(body).toMatchObject({ preview: true, persisted: null, restricted: true });
    expect(calls.qualityInputsScope[0]).toMatchObject({ restricted: true });
    expect(calls.qualityPersistScope).toEqual([]);
    expect(audits).toEqual([]);
  });
});
