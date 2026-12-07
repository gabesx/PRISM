import { NextRequest } from "next/server";
import { failure } from "@/lib/capacity/gate";
import { can } from "@/lib/delivery/access";
import { prisma } from "@/lib/db";
import { canSeeRepo } from "@/lib/delivery/scope";
import { deliveryGate, json, rangeFrom, readBody } from "@/lib/delivery/gate";
import { loadReliability } from "@/lib/delivery/flow/reliability";
import { pageParams } from "@/lib/delivery/flow/link";
import { bottleneckDistribution, DELIVERY_RULES } from "@/lib/delivery/rules/engine";
import { listDeliveryRisks, loadDeliveryConfig, RiskError, transitionDeliveryRisk, type RiskAction } from "@/lib/delivery/rules/store";

export const dynamic = "force-dynamic";
const csv = (v: string | null) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10) : undefined);
const fail = (e: unknown, what: string) => (e instanceof RiskError ? json({ message: e.message }, e.status) : failure(e, what));

/**
 * Reliability overview for the period: flow, lead-time breakdown, deployment timeline, weekly trends, incident association, recovery, source freshness,
 * stored delivery risks and the rule catalogue. Reading never evaluates anything. Aggregates need delivery.view; rows that name PRs, deployments or
 * incidents need delivery.view_evidence. Stored risks are shown to unrestricted viewers only (restricted viewers use the live preview).
 */
export async function GET(req: NextRequest) {
  const g = await deliveryGate("reliability", "delivery.view");
  if (!g.ok) return g.response;
  const q = req.nextUrl.searchParams;
  const range = rangeFrom(q);
  if ("status" in range) return range;
  const evidence = can(g.user, "delivery.view_evidence");
  const { page: dPage, pageSize } = pageParams(new URLSearchParams({ page: q.get("dPage") ?? "", pageSize: q.get("pageSize") ?? "" }));
  const iPage = pageParams(new URLSearchParams({ page: q.get("iPage") ?? "" })).page;
  const rPage = pageParams(new URLSearchParams({ page: q.get("rPage") ?? "" })).page;
  const repoId = Number(q.get("repositoryId"));
  try {
    // A repository outside the viewer's scope looks exactly like one that does not exist.
    if (q.get("repositoryId") && Number.isInteger(repoId) && repoId > 0 && (!canSeeRepo(g.scope, repoId) || !(await prisma.scmRepository.findUnique({ where: { id: repoId }, select: { id: true } })))) return json({ message: "Repository not found." }, 404);
    const config = await loadDeliveryConfig();
    const data = await loadReliability(g.scope, { ...range, repositoryId: Number.isInteger(repoId) && repoId > 0 ? repoId : null, dPage, iPage, pageSize, evidence });
    const stored = await listDeliveryRisks(g.user, g.scope, { status: csv(q.get("status")), ruleId: q.get("ruleId") ?? undefined, includeResolved: q.get("resolved") === "1" }, rPage, pageSize);
    const live = g.scope.restricted ? { risks: [], total: 0, page: rPage, pageSize } : await listDeliveryRisks(g.user, g.scope, {}, 1, 100);
    const risks = evidence ? stored.risks : stored.risks.map((r) => ({ ...r, evidence: { issueKeys: [], facts: {} } }));
    return json({
      ...data,
      risks, risksTotal: stored.total, risksPage: stored.page,
      bottlenecks: bottleneckDistribution(live.risks.filter((r) => r.status !== "resolved").map((r) => ({ ruleId: r.ruleId, repository: r.scope.name, status: "breached" }))),
      rules: Object.values(DELIVERY_RULES).map((r) => ({ ...r, config: config.rules[r.id] })),
      restricted: g.scope.restricted,
      capabilities: { evidence, manage: can(g.user, "delivery.manage_risks") && !g.scope.restricted, configure: can(g.user, "delivery.configure") },
      note: g.scope.restricted ? "Stored risks describe repositories across the organisation. Run a live preview to see risks computed from the repositories you can see." : undefined,
    });
  } catch (e) {
    return fail(e, "load the reliability overview");
  }
}

/** body: { action: acknowledge | dismiss | resolve | reopen, id, version, reason?, note? }. Unrestricted viewers with delivery.manage_risks only. */
export async function PATCH(req: NextRequest) {
  const g = await deliveryGate("reliability", "delivery.manage_risks");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b || !Number.isInteger(b.id) || !Number.isInteger(b.version)) return json({ message: "Invalid request." }, 400);
  if (!["acknowledge", "dismiss", "resolve", "reopen"].includes(b.action as string)) return json({ message: "Unknown action." }, 422);
  try {
    const risk = await transitionDeliveryRisk(g.user, g.scope, { action: b.action as RiskAction, id: b.id as number, version: b.version as number, reason: typeof b.reason === "string" ? b.reason : null, note: typeof b.note === "string" ? b.note : null });
    return json({ risk });
  } catch (e) {
    return fail(e, "change the risk");
  }
}
