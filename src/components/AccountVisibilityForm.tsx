"use client";

import { useState } from "react";
import type { ManagedAccount } from "./UserAccessWorkspace";

type JiraUserOption = {
  id: number;
  name: string;
  squad: string | null;
  jiraAccountId: string | null;
};

type Team = { id: string; name: string };

export type AccountVisibilityFormProps = {
  account: ManagedAccount;
  divisions: string[];
  tribes: string[];
  jiraUsers: JiraUserOption[];
  jiraConfigured: boolean;
};

type Mode = "all" | "team" | "user";

type Draft = {
  mode: Mode;
  teamIds: string[];
  jiraUserIds: number[]; // used in "user" mode
  roles: string; // advanced, comma-separated
  tribes: string;
};

function toDraft(a: ManagedAccount): Draft {
  const restricted =
    a.rolesScope !== null || a.tribesScope !== null || a.jiraUserIdsScope !== null;
  return {
    mode: restricted ? "user" : "all",
    teamIds: [],
    jiraUserIds: a.jiraUserIdsScope ?? [],
    roles: (a.rolesScope ?? []).join(", "),
    tribes: (a.tribesScope ?? []).join(", "),
  };
}

const splitList = (s: string) => s.split(",").map((v) => v.trim()).filter(Boolean);

const MODE_OPTIONS: { value: Mode; label: string; hint: string }[] = [
  { value: "all", label: "All team members", hint: "No row-level restriction" },
  { value: "team", label: "By Atlassian team", hint: "Restrict rows to selected teams" },
  { value: "user", label: "By person", hint: "Choose specific people" },
];

export default function AccountVisibilityForm({
  account,
  divisions,
  tribes,
  jiraUsers,
  jiraConfigured,
}: AccountVisibilityFormProps) {
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  // Atlassian Teams — persists across account switches since this component stays mounted
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [teamsBusy, setTeamsBusy] = useState(false);
  const [teamsError, setTeamsError] = useState<string | null>(null);
  const [teamMembers, setTeamMembers] = useState<Record<string, { ids: number[]; total: number }>>({});
  const [memberBusy, setMemberBusy] = useState<string | null>(null);

  const draft = drafts[account.id] ?? toDraft(account);

  function update(patch: Partial<Draft>) {
    setDrafts((d) => ({ ...d, [account.id]: { ...draft, ...patch } }));
    setStatus(null);
  }

  async function loadTeams() {
    setTeamsBusy(true);
    setTeamsError(null);
    try {
      const res = await fetch("/api/settings/jira/teams");
      const data = await res.json();
      if (res.ok && data.success) setTeams(data.teams);
      else setTeamsError(data.message ?? "Could not load Atlassian teams.");
    } catch {
      setTeamsError("Network error loading Atlassian teams.");
    } finally {
      setTeamsBusy(false);
    }
  }

  async function ensureTeamMembers(teamId: string): Promise<void> {
    if (teamMembers[teamId]) return;
    setMemberBusy(teamId);
    try {
      const res = await fetch(`/api/settings/jira/teams?teamId=${encodeURIComponent(teamId)}`);
      const data = await res.json();
      if (!res.ok || !data.success) return;
      const members = data.members as { accountId: string }[];
      const byAccount = new Map(
        jiraUsers.filter((j) => j.jiraAccountId).map((j) => [j.jiraAccountId!, j.id])
      );
      const ids = members
        .map((m) => byAccount.get(m.accountId))
        .filter((v): v is number => v != null);
      setTeamMembers((t) => ({ ...t, [teamId]: { ids, total: members.length } }));
    } finally {
      setMemberBusy(null);
    }
  }

  function effectiveTeamUserIds(d: Draft): number[] {
    const ids = new Set<number>();
    for (const teamId of d.teamIds) {
      for (const id of teamMembers[teamId]?.ids ?? []) ids.add(id);
    }
    return [...ids];
  }

  async function save() {
    setSaving(true);
    setStatus(null);
    const restricted = draft.mode !== "all";
    const jiraUserIds =
      draft.mode === "team" ? effectiveTeamUserIds(draft) : draft.mode === "user" ? draft.jiraUserIds : [];
    try {
      const res = await fetch("/api/settings/performance-visibility", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: account.id,
          restricted,
          roles: restricted ? splitList(draft.roles) : [],
          tribes: restricted ? splitList(draft.tribes) : [],
          jiraUserIds,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setStatus({
          ok: true,
          msg:
            draft.mode === "team"
              ? `Saved — resolved to ${jiraUserIds.length} people. Cache invalidated.`
              : "Saved — cache invalidated.",
        });
        // team selections persist as explicit people, so reflect that in the draft
        if (draft.mode === "team") update({ mode: "user", jiraUserIds });
      } else {
        setStatus({ ok: false, msg: data.message ?? "Save failed." });
      }
    } catch {
      setStatus({ ok: false, msg: "Network error." });
    } finally {
      setSaving(false);
    }
  }

  function scopeSummary(d: Draft): string {
    if (d.mode === "all") return "All team members (unrestricted)";
    const parts: string[] = [];
    if (d.mode === "team") {
      const n = effectiveTeamUserIds(d).length;
      parts.push(`${d.teamIds.length} team${d.teamIds.length === 1 ? "" : "s"} → ${n} people`);
    } else if (d.jiraUserIds.length) {
      parts.push(`${d.jiraUserIds.length} ${d.jiraUserIds.length === 1 ? "person" : "people"}`);
    }
    const r = splitList(d.roles);
    const t = splitList(d.tribes);
    if (r.length) parts.push(`${r.length} division${r.length > 1 ? "s" : ""}`);
    if (t.length) parts.push(`${t.length} tribe${t.length > 1 ? "s" : ""}`);
    return parts.length ? `Restricted: ${parts.join(" + ")}` : "Restricted: sees nobody";
  }

  const saveDisabled = saving || memberBusy !== null || (draft.mode === "team" && draft.teamIds.length === 0);

  return (
    <div className="space-y-4">
      <datalist id="division-options">
        {divisions.map((d) => <option key={d} value={d} />)}
      </datalist>
      <datalist id="tribe-options">
        {tribes.map((t) => <option key={t} value={t} />)}
      </datalist>

      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Visibility scope</h3>
          <p className="text-sm text-slate-500 mt-0.5">
            Choose which people&apos;s performance rows this account can see.
          </p>
        </div>
        <span className="shrink-0 text-sm text-slate-500 whitespace-nowrap">{scopeSummary(draft)}</span>
      </div>

      {/* Mode picker */}
      <div className="grid gap-3 sm:grid-cols-3">
        {MODE_OPTIONS.map((opt) => {
          const active = draft.mode === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                update({ mode: opt.value });
                if (opt.value === "team" && !teams && jiraConfigured && !teamsBusy) void loadTeams();
              }}
              className={`rounded-lg border p-4 text-left transition-colors ${
                active ? "border-indigo-400 bg-indigo-50 ring-1 ring-indigo-200" : "border-slate-200 hover:bg-slate-50"
              }`}
            >
              <div className="flex items-center gap-2">
                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${
                    active ? "border-indigo-600" : "border-slate-300"
                  }`}
                >
                  {active && <span className="h-2 w-2 rounded-full bg-indigo-600" />}
                </span>
                <span className="text-sm font-medium text-slate-900">{opt.label}</span>
              </div>
              <p className="mt-1 text-xs text-slate-500">{opt.hint}</p>
            </button>
          );
        })}
      </div>

      {draft.mode === "team" && (
        <div className="space-y-2">
          {!jiraConfigured ? (
            <p className="text-sm text-amber-600">
              Jira isn&apos;t configured — add credentials and the organization ID in{" "}
              <a href="/settings" className="underline">Settings → General</a> first.
            </p>
          ) : teamsBusy && !teams ? (
            <p className="text-sm text-slate-400">Loading Atlassian teams…</p>
          ) : teamsError ? (
            <div className="flex items-start justify-between gap-4 rounded-lg border border-amber-200 bg-amber-50 p-4">
              <div className="flex gap-3">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-100 text-xs font-bold text-amber-700">
                  !
                </span>
                <div>
                  <p className="text-sm font-semibold text-amber-800">Couldn&apos;t load Atlassian teams</p>
                  <p className="mt-0.5 text-sm text-amber-700">{teamsError}</p>
                  <p className="mt-1 text-xs text-amber-600">
                    Retry, or switch to &quot;By person&quot; while the team integration is unavailable.
                  </p>
                </div>
              </div>
              <button
                onClick={loadTeams}
                disabled={teamsBusy}
                className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium text-amber-700 hover:bg-amber-100 disabled:opacity-60"
              >
                {teamsBusy ? "Retrying…" : "Retry"}
              </button>
            </div>
          ) : teams && teams.length === 0 ? (
            <p className="text-sm text-slate-400">No teams found in the organization.</p>
          ) : teams ? (
            <>
              <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 p-3 grid gap-1 sm:grid-cols-2">
                {teams.map((team) => {
                  const checked = draft.teamIds.includes(team.id);
                  const resolved = teamMembers[team.id];
                  return (
                    <label key={team.id} className="flex items-center gap-2 text-sm text-slate-700">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          update({
                            teamIds: e.target.checked
                              ? [...draft.teamIds, team.id]
                              : draft.teamIds.filter((t) => t !== team.id),
                          });
                          if (e.target.checked) void ensureTeamMembers(team.id);
                        }}
                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span className="truncate">{team.name}</span>{" "}
                      {checked && (
                        <span className="whitespace-nowrap text-xs text-slate-400">
                          {memberBusy === team.id
                            ? "…"
                            : resolved
                              ? `(${resolved.ids.length} of ${resolved.total} matched)`
                              : ""}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
              {draft.teamIds.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 p-4 text-sm">
                  <p className="font-medium text-slate-700">No teams selected</p>
                  <p className="mt-0.5 text-slate-400">
                    Choose one or more teams after the list loads to create a restricted scope.
                  </p>
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  Resolves to <strong>{effectiveTeamUserIds(draft).length}</strong>{" "}
                  synced people on save. Team picks are stored as those people — re-save
                  here after team membership changes. Unmatched members haven&apos;t
                  appeared in any synced issue yet.
                </p>
              )}
            </>
          ) : null}
        </div>
      )}

      {draft.mode === "user" && (
        <div>
          {jiraUsers.length === 0 ? (
            <p className="text-sm text-slate-400">No Jira users yet — run a sync first.</p>
          ) : (
            <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 p-3 grid gap-1 sm:grid-cols-2">
              {jiraUsers.map((ju) => (
                <label key={ju.id} className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={draft.jiraUserIds.includes(ju.id)}
                    onChange={(e) =>
                      update({
                        jiraUserIds: e.target.checked
                          ? [...draft.jiraUserIds, ju.id]
                          : draft.jiraUserIds.filter((v) => v !== ju.id),
                      })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span className="truncate">{ju.name}</span>
                  {ju.squad && <span className="text-xs text-slate-400">({ju.squad})</span>}
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      {draft.mode !== "all" && (
        <details className="text-sm">
          <summary className="cursor-pointer text-slate-600">
            Advanced: divisions &amp; tribes (dynamic scopes)
          </summary>
          <div className="grid gap-4 sm:grid-cols-2 mt-3">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Squad divisions</label>
              <input
                type="text"
                list="division-options"
                value={draft.roles}
                onChange={(e) => update({ roles: e.target.value })}
                placeholder="e.g. QA, Backend"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <p className="text-xs text-slate-400 mt-1">
                Comma-separated; follows the squad roster, so membership stays current.
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Tribes</label>
              <input
                type="text"
                list="tribe-options"
                value={draft.tribes}
                onChange={(e) => update({ tribes: e.target.value })}
                placeholder="e.g. Commercial"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <p className="text-xs text-slate-400 mt-1">Comma-separated tribe names.</p>
            </div>
          </div>
        </details>
      )}

      <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-4">
        <p className="text-sm font-semibold text-amber-800">
          Saving a visibility scope clears the performance cache for everyone.
        </p>
        <p className="mt-0.5 text-xs text-amber-700">
          The selected scope applies to this account&apos;s performance-row visibility.
        </p>
      </div>

      <div className="flex items-center gap-4">
        <button
          onClick={save}
          disabled={saveDisabled}
          className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
        >
          {saving ? "Saving…" : "Save scope"}
        </button>
        {draft.mode === "team" && draft.teamIds.length === 0 ? (
          <span className="text-sm text-slate-400">Save is unavailable until at least one team is selected.</span>
        ) : (
          status && (
            <span className={`text-sm ${status.ok ? "text-emerald-700" : "text-red-600"}`}>{status.msg}</span>
          )
        )}
      </div>
    </div>
  );
}
