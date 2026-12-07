"use client";

import { useState } from "react";
import CreateUserForm, { type CreatedUser } from "./CreateUserForm";
import AccountsTable from "./AccountsTable";
import AccountListPane from "./AccountListPane";
import AccountDetailPane from "./AccountDetailPane";

export type ManagedAccount = {
  id: number;
  name: string;
  email: string;
  role: string;
  /** The display name of the role, and the built-in role it is based on (a custom role inherits that role's capabilities). */
  roleLabel: string;
  baseRole: string;
  isActive: boolean;
  hasPerformanceAccess: boolean;
  rolesScope: string[] | null;
  tribesScope: string[] | null;
  jiraUserIdsScope: number[] | null;
  /** The Team Roster person with the same email, when exactly one matches (read-only link; see lib/roster/accountLinks). */
  /** Google sign-in: set once the person has linked a Google account (never the Google email or subject). */
  google: { linkedAt: string; lastLoginAt: string | null } | null;
  roster: { memberId: number; division: string; tribe: string | null; squad: string | null } | null;
};

export type RoleOption = { key: string; label: string; baseRole: string };

type JiraUserOption = { id: number; name: string; squad: string | null; jiraAccountId: string | null };

export type UserAccessWorkspaceProps = {
  currentUserId: number;
  accounts: ManagedAccount[];
  /** Open this account on arrival (the Team Roster links here). */
  initialSelectedId?: number | null;
  roleOptions: RoleOption[];
  divisions: string[];
  tribes: string[];
  jiraUsers: JiraUserOption[];
  jiraConfigured: boolean;
};

export default function UserAccessWorkspace({
  currentUserId,
  accounts: initialAccounts,
  initialSelectedId = null,
  roleOptions,
  divisions,
  tribes,
  jiraUsers,
  jiraConfigured,
}: UserAccessWorkspaceProps) {
  const [accounts, setAccounts] = useState<ManagedAccount[]>(initialAccounts);
  const [selectedId, setSelectedId] = useState<number | null>(initialSelectedId);
  const [creating, setCreating] = useState(false);

  function handleCreated(u: CreatedUser) {
    setAccounts((a) =>
      [...a, { ...u, rolesScope: null, tribesScope: null, jiraUserIdsScope: null, roster: null, google: null }].sort((x, y) =>
        x.name.localeCompare(y.name)
      )
    );
    setCreating(false);
    setSelectedId(u.id);
  }

  function handleAccountSaved(
    u: Omit<ManagedAccount, "rolesScope" | "tribesScope" | "jiraUserIdsScope" | "roster" | "google">
  ) {
    setAccounts((a) => a.map((x) => (x.id === u.id ? { ...x, ...u } : x)));
  }

  const inWorkspace = selectedId !== null || creating;
  const selectedAccount = selectedId !== null ? accounts.find((a) => a.id === selectedId) ?? null : null;

  if (!inWorkspace) {
    return (
      <AccountsTable
        currentUserId={currentUserId}
        users={accounts}
        roleOptions={roleOptions}
        onEdit={(id) => setSelectedId(id)}
        onUpdated={handleAccountSaved}
        onAddNew={() => setCreating(true)}
      />
    );
  }

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[360px_1fr]">
      <AccountListPane
        accounts={accounts}
        currentUserId={currentUserId}
        selectedId={selectedId}
        creating={creating}
        onSelect={(id) => {
          setSelectedId(id);
          setCreating(false);
        }}
        onBack={() => {
          setSelectedId(null);
          setCreating(false);
        }}
        onAddNew={() => setCreating(true)}
      />
      {creating ? (
        <CreateUserForm roleOptions={roleOptions} onCreated={handleCreated} onCancel={() => setCreating(false)} />
      ) : selectedAccount ? (
        <AccountDetailPane
          account={selectedAccount}
          roleOptions={roleOptions}
          currentUserId={currentUserId}
          divisions={divisions}
          tribes={tribes}
          jiraUsers={jiraUsers}
          jiraConfigured={jiraConfigured}
          onSaved={handleAccountSaved}
        />
      ) : (
        <div className="bg-white rounded-xl shadow-sm p-6 text-sm text-slate-500">
          Choose an account to manage its role, access, and visibility scope.
        </div>
      )}
    </div>
  );
}
