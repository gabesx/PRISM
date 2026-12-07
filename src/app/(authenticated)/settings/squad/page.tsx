import { canManagePersonLeave, getCurrentUser, hasPermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { getJiraCreds } from "@/lib/performance/jira";
import { getPerfConfig } from "@/lib/performance/config";
import { loadActorContext } from "@/lib/performance/actor";
import TeamRosterTabs from "@/components/TeamRosterTabs";
import PersonLeaveEditor from "@/components/PersonLeaveEditor";
import { linkAccountsToRoster } from "@/lib/roster/accountLinks";
import { loadRolesFresh } from "@/lib/roles/store";

export const dynamic = "force-dynamic";

export default async function SquadRosterPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  const canRoster = hasPermission(user, "manage_users");
  if (!canRoster && !canManagePersonLeave(user)) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          Managing the team roster requires the <code>manage_users</code> permission.
        </p>
      </div>
    );
  }

  if (!canRoster) {
    const ctx = await loadActorContext(user);
    const scopedIds = ctx.visibleIds;
    const people =
      scopedIds === null
        ? ctx.jiraUsers
        : ctx.jiraUsers.filter((j) => scopedIds.includes(j.id));
    const holidayYmds = ctx.cfg.useIndonesianHolidays ? ctx.cfg.indonesianHolidays : [];

    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">On leave</h1>
          <p className="text-sm text-slate-500 mt-1">
            Record when people on your team are away. Only people in your performance visibility
            appear here. Weekday leave days reduce that person&apos;s expected SP.
          </p>
        </div>
        <PersonLeaveEditor
          jiraUsers={people.map((j) => ({ id: j.id, name: j.name }))}
          holidayYmds={holidayYmds}
        />
      </div>
    );
  }

  const [members, jiraUsers, fullAccessPool, jiraCreds, cfg, accounts, roles] = await Promise.all([
    prisma.squadRosterMember.findMany({ orderBy: { name: "asc" } }),
    prisma.jiraUser.findMany({
      where: { deletedAt: null, isActive: true },
      select: { id: true, name: true, jiraAccountId: true, email: true, role: true, tribe: true, squad: true },
      orderBy: { name: "asc" },
    }),
    getSetting<string>("performance.full_access_pool"),
    getJiraCreds(),
    getPerfConfig(),
    prisma.user.findMany({ where: { deletedAt: null }, select: { id: true, name: true, email: true, role: true } }),
    loadRolesFresh(),
  ]);
  const { accountByMember } = linkAccountsToRoster(accounts, members);
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const accountLinks: Record<number, { id: number; name: string; roleLabel: string }> = {};
  for (const [memberId, accountId] of accountByMember) {
    const a = accountById.get(accountId);
    if (a) accountLinks[memberId] = { id: a.id, name: a.name, roleLabel: roles.get(a.role)?.label ?? a.role };
  }
  const jiraConfigured = jiraCreds !== null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Team Roster</h1>
        <p className="text-sm text-slate-500 mt-1">
          maps people to squad divisions (PRD §6.3 — drives QA membership and division-scoped
          visibility), defines who the <code>squad</code> full-access pool contains (§2.4),
          links GitHub logins, and records personal leave (On leave tab) so utilisation expected
          SP is pro-rated. Current pool mode:{" "}
          <strong>{fullAccessPool}</strong>
          {fullAccessPool === "squad" && members.length === 0 && (
            <span className="text-amber-600">
              {" "}
              — roster empty, so people without a visibility scope see nobody (admins still see everyone). Import a roster, or set
              the pool to <code>all</code> or enable &ldquo;Let everyone see everyone while the roster is empty&rdquo; in Settings → General.
            </span>
          )}
        </p>
      </div>
      <TeamRosterTabs
        initialMembers={members.map((m) => ({
          id: m.id,
          name: m.name,
          jiraAccountId: m.jiraAccountId,
          email: m.email,
          division: m.division,
          tribe: m.tribe,
          squad: m.squad,
        }))}
        jiraUsers={jiraUsers}
        accountLinks={accountLinks}
        jiraConfigured={jiraConfigured}
        holidayYmds={cfg.useIndonesianHolidays ? cfg.indonesianHolidays : []}
      />
    </div>
  );
}
