import Link from "next/link";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { readAuthConfig } from "@/lib/config/authConfig";
import { listRegistrationRequests } from "@/lib/registration";
import { baseRank, canAssignRole } from "@/lib/roles/delegation";
import { loadRolesFresh } from "@/lib/roles/store";
import type { SessionUser } from "@/lib/roles/session";
import RegistrationRequests, { type AuditRow } from "@/components/RegistrationRequests";

export const dynamic = "force-dynamic";

export default async function RegistrationRequestsPage() {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!hasPermission(user, "manage_users")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          Reviewing registration requests requires the <code>manage_users</code> permission.
        </p>
      </div>
    );
  }
  const [cfg, initial, roles, audit] = await Promise.all([
    readAuthConfig(),
    listRegistrationRequests("pending"),
    loadRolesFresh(),
    prisma.auditLog.findMany({ where: { action: { startsWith: "registration." }, category: "security" }, orderBy: { id: "desc" }, take: 30, include: { user: { select: { name: true } } } }),
  ]);
  // Only offer roles this approver may assign; the server checks again on every decision.
  const assignable: { key: string; label: string }[] = [];
  for (const r of roles.values()) if ((await canAssignRole(user as SessionUser, r.key)).ok) assignable.push({ key: r.key, label: r.label });
  assignable.sort((a, b) => baseRank(roles.get(a.key)?.baseRole ?? "user") - baseRank(roles.get(b.key)?.baseRole ?? "user") || a.label.localeCompare(b.label)); // least access first: the safe choice is at the top
  const subjects = new Map((await prisma.user.findMany({ where: { id: { in: audit.map((a) => Number(a.resourceId)).filter((n) => Number.isInteger(n)) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const history: AuditRow[] = audit.map((a) => {
    let details: Record<string, unknown> = {};
    try { details = a.details ? JSON.parse(a.details) : {}; } catch { /* unreadable details: show the action alone */ }
    return { id: a.id, at: a.createdAt.toISOString(), action: a.action, actor: a.user?.name ?? null, subject: subjects.get(Number(a.resourceId)) ?? null, decision: typeof details.decision === "string" ? details.decision : null, role: typeof details.role === "string" ? details.role : null };
  });
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Registration requests</h1>
          <p className="text-sm text-slate-500 mt-1">
            People who signed in with Google from an allowed domain and are waiting for access. Nobody gets in until a request is approved.
          </p>
        </div>
        <Link href="/settings/users" className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50">← User Management</Link>
      </div>
      <RegistrationRequests
        currentUserId={user.id}
        mode={cfg["registration.mode"]}
        allowedDomains={cfg["auth.allowed_domains"]}
        initial={initial}
        roles={assignable}
        history={history}
      />
    </div>
  );
}
