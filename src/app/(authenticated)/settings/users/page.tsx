import { getCurrentUser, hasPermission, permissionsFor } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getJiraCreds } from "@/lib/performance/jira";
import { parseScope } from "@/lib/performance/visibility";
import { pendingRegistrationCount } from "@/lib/registration";
import { loadRolesFresh } from "@/lib/roles/store";
import { linkAccountsToRoster } from "@/lib/roster/accountLinks";
import UserAccessWorkspace, { type ManagedAccount, type RoleOption } from "@/components/UserAccessWorkspace";

export const dynamic = "force-dynamic";

export default async function UsersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) return null;

  if (!hasPermission(user, "manage_users")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          Managing users requires the <code>manage_users</code> permission.
        </p>
      </div>
    );
  }

  const [users, jiraUsers, roster, jiraCreds, identities, pendingRegistrations] = await Promise.all([
    prisma.user.findMany({ where: { deletedAt: null, status: "active" }, orderBy: { name: "asc" } }), // pending/rejected sign-ups are handled under Registration requests
    prisma.jiraUser.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, jiraAccountId: true, role: true, tribe: true, squad: true },
    }),
    prisma.squadRosterMember.findMany({ select: { id: true, email: true, division: true, tribe: true, squad: true } }),
    getJiraCreds(),
    prisma.userIdentity.findMany({ where: { provider: "google" }, select: { userId: true, linkedAt: true, lastLoginAt: true } }),
    pendingRegistrationCount().catch(() => 0),
  ]);
  const googleByUser = new Map(identities.map((i) => [i.userId, i]));

  const roles = await loadRolesFresh();
  const roleOptions: RoleOption[] = [...roles.values()].map((r) => ({ key: r.key, label: r.label, baseRole: r.baseRole }));
  const { memberByAccount } = linkAccountsToRoster(users, roster);
  const rosterById = new Map(roster.map((m) => [m.id, m]));
  const accounts: ManagedAccount[] = users.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    roleLabel: roles.get(u.role)?.label ?? u.role,
    baseRole: roles.get(u.role)?.baseRole ?? "user",
    isActive: u.isActive,
    hasPerformanceAccess: permissionsFor({ role: roles.get(u.role)?.baseRole ?? "user", extraPermissions: u.extraPermissions }).includes("access_performance"),
    rolesScope: parseScope(u.performanceRolesScope),
    tribesScope: parseScope(u.performanceTribesScope),
    jiraUserIdsScope: parseScope(u.performanceJiraUserIdsScope)?.map(Number) ?? null,
    google: (() => {
      const g = googleByUser.get(u.id);
      return g ? { linkedAt: g.linkedAt.toISOString(), lastLoginAt: g.lastLoginAt?.toISOString() ?? null } : null;
    })(),
    roster: (() => {
      const m = rosterById.get(memberByAccount.get(u.id) ?? -1);
      return m ? { memberId: m.id, division: m.division, tribe: m.tribe, squad: m.squad } : null;
    })(),
  }));
  const wanted = Number((await searchParams).account);
  const initialSelectedId = Number.isInteger(wanted) && accounts.some((a) => a.id === wanted) ? wanted : null;

  const divisions = [
    ...new Set(
      [...jiraUsers.map((j) => j.role), ...roster.map((m) => m.division)].filter(
        (v): v is string => !!v
      )
    ),
  ].sort();
  const tribes = [
    ...new Set(
      [...jiraUsers.map((j) => j.tribe), ...roster.map((m) => m.tribe)].filter(
        (v): v is string => !!v
      )
    ),
  ].sort();
  const jiraConfigured = jiraCreds !== null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">User Management</h1>
          <p className="text-sm text-slate-500 mt-1">
            Manage accounts, dashboard roles, and who can see performance data.
          </p>
        </div>
        <a href="/settings/users/registrations" className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
          Registration requests
          {pendingRegistrations > 0 && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">{pendingRegistrations} pending</span>}
        </a>
      </div>
      <div className="flex items-start gap-3 rounded-lg border border-blue-100 bg-blue-50 p-4">
        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-100 text-xs font-bold text-blue-700">
          i
        </span>
        <p className="text-sm text-blue-800">
          Admin, supervisor, and manager roles get dashboard access by default. Standard
          users need an explicit dashboard grant. Visibility scopes (PRD §2.4 / §2.5) apply
          separately to performance rows, and saving one invalidates the entire performance
          cache.
        </p>
      </div>
      <UserAccessWorkspace
        currentUserId={user.id}
        initialSelectedId={initialSelectedId}
        accounts={accounts}
        roleOptions={roleOptions}
        divisions={divisions}
        tribes={tribes}
        jiraUsers={jiraUsers.map((j) => ({
          id: j.id,
          name: j.name,
          squad: j.squad,
          jiraAccountId: j.jiraAccountId,
        }))}
        jiraConfigured={jiraConfigured}
      />
    </div>
  );
}
