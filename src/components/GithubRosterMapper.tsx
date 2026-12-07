"use client";

import { useEffect, useState } from "react";

type Suggestion = {
  rosterMemberId: number;
  rosterName: string;
  rosterEmail: string;
  githubLogin: string;
  githubUserId: string | null;
  githubEmail: string;
  source: "org" | "commit";
};

type LinkedMember = {
  id: number;
  name: string;
  email: string | null;
  githubLogin: string | null;
  githubUserId: string | null;
};

type GithubIdentity = {
  login: string;
  userId: string | null;
  email: string | null;
  source: "org" | "commit";
};

type Conflict = {
  kind: "duplicate_roster_email" | "github_already_linked";
  email?: string;
  githubLogin?: string;
  rosterMemberIds: number[];
};

type MappingPayload = {
  configured: boolean;
  warning: string | null;
  diagnostics?: {
    org_identities: number;
    commit_identities: number;
    roster_total: number;
    roster_with_email: number;
    roster_unlinked: number;
  };
  coverage?: {
    total: number;
    linked: number;
    unmatched: number;
    no_email: number;
    percent: number;
  };
  suggestions: Suggestion[];
  linked: LinkedMember[];
  unmatchedGithub: GithubIdentity[];
  unmatchedRoster: LinkedMember[];
  conflicts: Conflict[];
};

type Status = { ok: boolean; message: string };

function sourceBadge(source: "org" | "commit") {
  return (
    <span
      className={
        source === "org"
          ? "rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700"
          : "rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700"
      }
    >
      {source}
    </span>
  );
}

function conflictMessage(conflict: Conflict) {
  if (conflict.kind === "duplicate_roster_email") {
    return `Roster email ${conflict.email ?? "unknown"} is used by multiple members.`;
  }

  return `GitHub login @${conflict.githubLogin ?? "unknown"} is already linked to another roster member.`;
}

export default function GithubRosterMapper() {
  const [data, setData] = useState<MappingPayload | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [manualMemberId, setManualMemberId] = useState("");
  const [manualLogin, setManualLogin] = useState("");
  const [unmatchedLinks, setUnmatchedLinks] = useState<Record<string, string>>({});

  async function load() {
    setBusy(true);
    try {
      const response = await fetch("/api/settings/github-roster");
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        setStatus({ ok: false, message: payload.message ?? "Could not load GitHub mapping." });
        return;
      }

      const mapping = payload as MappingPayload & { success: true };
      setData(mapping);
      setSelected(new Set(mapping.suggestions.map((suggestion) => suggestion.rosterMemberId)));
      setUnmatchedLinks({});
    } catch {
      setStatus({ ok: false, message: "Network error loading GitHub mapping." });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timeout);
  }, []);

  function toggleSuggestion(id: number) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function saveSelected() {
    if (!data) return;
    const links = data.suggestions
      .filter((suggestion) => selected.has(suggestion.rosterMemberId))
      .map(({ rosterMemberId, githubLogin, githubUserId }) => ({
        rosterMemberId,
        githubLogin,
        githubUserId,
      }));
    if (links.length === 0) return;

    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch("/api/settings/github-roster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ links }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        setStatus({ ok: false, message: payload.message ?? "Could not save GitHub links." });
        return;
      }

      setStatus({ ok: true, message: `Saved ${payload.updated} GitHub link(s).` });
      await load();
    } catch {
      setStatus({ ok: false, message: "Network error saving GitHub links." });
    } finally {
      setBusy(false);
    }
  }

  async function saveManualLink() {
    const rosterMemberId = Number(manualMemberId);
    const githubLogin = manualLogin.trim().replace(/^@/, "");
    if (!Number.isInteger(rosterMemberId) || rosterMemberId <= 0 || !githubLogin) {
      setStatus({ ok: false, message: "Pick a roster member and enter a GitHub login." });
      return;
    }

    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch("/api/settings/github-roster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          links: [{ rosterMemberId, githubLogin, githubUserId: null }],
        }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        setStatus({ ok: false, message: payload.message ?? "Could not save GitHub link." });
        return;
      }
      if (payload.updated === 0) {
        setStatus({
          ok: false,
          message: "Link was not saved — that login may already belong to another roster member.",
        });
        return;
      }
      setManualMemberId("");
      setManualLogin("");
      setStatus({ ok: true, message: `Linked @${githubLogin}.` });
      await load();
    } catch {
      setStatus({ ok: false, message: "Network error saving GitHub link." });
    } finally {
      setBusy(false);
    }
  }

  async function linkUnmatched(identity: GithubIdentity) {
    const rosterMemberId = Number(unmatchedLinks[identity.login] ?? "");
    if (!Number.isInteger(rosterMemberId) || rosterMemberId <= 0) {
      setStatus({ ok: false, message: "Pick a roster member to link." });
      return;
    }

    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch("/api/settings/github-roster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          links: [
            {
              rosterMemberId,
              githubLogin: identity.login,
              githubUserId: identity.userId,
            },
          ],
        }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        setStatus({ ok: false, message: payload.message ?? "Could not save GitHub link." });
        return;
      }
      if (payload.updated === 0) {
        setStatus({
          ok: false,
          message: "Link was not saved — that login may already belong to another roster member.",
        });
        return;
      }
      setStatus({ ok: true, message: `Linked @${identity.login}.` });
      await load();
    } catch {
      setStatus({ ok: false, message: "Network error saving GitHub link." });
    } finally {
      setBusy(false);
    }
  }

  async function unlink(rosterMemberId: number) {
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch(
        `/api/settings/github-roster?rosterMemberId=${encodeURIComponent(rosterMemberId)}`,
        { method: "DELETE" }
      );
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        setStatus({ ok: false, message: payload.message ?? "Could not unlink GitHub account." });
        return;
      }

      setStatus({ ok: true, message: "GitHub account unlinked." });
      await load();
    } catch {
      setStatus({ ok: false, message: "Network error unlinking GitHub account." });
    } finally {
      setBusy(false);
    }
  }

  if (!data && !status) {
    return <p className="text-sm text-slate-500">Loading GitHub roster mapping…</p>;
  }

  if (!data) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
        {status?.message}
      </div>
    );
  }

  if (!data.configured) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-800">
        GitHub isn&apos;t configured. Add GitHub credentials and enable the integration in{" "}
        <a href="/settings" className="font-medium underline">
          Settings → General
        </a>
        .
      </div>
    );
  }

  const manualCandidates = (() => {
    const byId = new Map<number, LinkedMember>();
    for (const member of data.unmatchedRoster) {
      byId.set(member.id, member);
    }
    for (const suggestion of data.suggestions) {
      if (!byId.has(suggestion.rosterMemberId)) {
        byId.set(suggestion.rosterMemberId, {
          id: suggestion.rosterMemberId,
          name: suggestion.rosterName,
          email: suggestion.rosterEmail,
          githubLogin: null,
          githubUserId: null,
        });
      }
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  })();

  const coverage = data.coverage;

  return (
    <div className="space-y-4">
      {coverage && coverage.total > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">Coverage</h2>
            <span className="text-xs text-slate-500">
              <span className="text-base font-semibold text-slate-900">{coverage.percent}%</span> of{" "}
              {coverage.total} roster members linked
            </span>
          </div>
          {/* One bar, three segments — the same three numbers below, so the
              shape of the remaining work is readable at a glance. */}
          <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-slate-100">
            <div
              className="bg-emerald-500"
              style={{ width: `${(coverage.linked / coverage.total) * 100}%` }}
            />
            <div
              className="bg-amber-400"
              style={{ width: `${(coverage.unmatched / coverage.total) * 100}%` }}
            />
            <div
              className="bg-slate-400"
              style={{ width: `${(coverage.no_email / coverage.total) * 100}%` }}
            />
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: "Linked", value: coverage.linked, tone: "text-emerald-700", hint: "GitHub login saved" },
              { label: "Unmatched", value: coverage.unmatched, tone: "text-amber-700", hint: "has an email, no login yet" },
              { label: "No email", value: coverage.no_email, tone: "text-slate-600", hint: "cannot be matched — add an email first" },
              { label: "GitHub unclaimed", value: data.unmatchedGithub.length, tone: "text-slate-600", hint: "org logins with no roster member" },
            ].map((s) => (
              <div key={s.label} className="rounded-lg border border-slate-200 px-3 py-2">
                <dt className="text-[11px] uppercase tracking-wide text-slate-500">{s.label}</dt>
                <dd className={`text-lg font-semibold ${s.tone}`}>{s.value}</dd>
                <p className="text-[11px] text-slate-400">{s.hint}</p>
              </div>
            ))}
          </dl>
          {coverage.no_email > 0 && (
            <p className="mt-3 text-xs text-slate-500">
              {coverage.no_email} member{coverage.no_email === 1 ? "" : "s"} cannot be matched until
              an email is set on{" "}
              <a href="/settings/squad" className="font-medium underline">
                Team Roster
              </a>
              . Suggestions below still need confirming one by one — nothing is linked automatically.
            </p>
          )}
        </section>
      )}

      {status && (
        <p className={`text-sm ${status.ok ? "text-emerald-700" : "text-red-600"}`}>
          {status.message}
        </p>
      )}

      {data.warning && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-medium">Org email lookup unavailable</p>
          <p className="mt-1">{data.warning}</p>
          {data.diagnostics && (
            <p className="mt-2 text-xs text-amber-800/90">
              Loaded {data.diagnostics.commit_identities} commit identity(ies) from SCM sync,{" "}
              {data.diagnostics.roster_with_email} roster email(s) on {data.diagnostics.roster_total}{" "}
              member(s).
              {data.diagnostics.commit_identities === 0 && (
                <>
                  {" "}
                  Run SCM sync from{" "}
                  <a href="/settings" className="font-medium underline">
                    Settings → General
                  </a>{" "}
                  to populate commit-email fallback.
                </>
              )}
            </p>
          )}
        </div>
      )}

      {data.conflicts.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <p className="font-medium">Some matches need attention</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {data.conflicts.map((conflict, index) => (
              <li key={`${conflict.kind}-${conflict.email ?? conflict.githubLogin}-${index}`}>
                {conflictMessage(conflict)}
              </li>
            ))}
          </ul>
        </div>
      )}

      <section className="rounded-xl bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-900">
              Suggested matches
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Confirm email matches before adding GitHub identities to the roster.
            </p>
          </div>
          <button
            type="button"
            onClick={saveSelected}
            disabled={busy || selected.size === 0}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {busy ? "Saving…" : `Save selected${selected.size ? ` (${selected.size})` : ""}`}
          </button>
        </div>

        {data.suggestions.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">No suggested matches found.</p>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="w-10 px-3 py-2 font-semibold">Save</th>
                  <th className="px-3 py-2 font-semibold">Roster</th>
                  <th className="px-3 py-2 font-semibold">Email</th>
                  <th className="px-3 py-2 font-semibold">GitHub</th>
                  <th className="px-3 py-2 font-semibold">Source</th>
                </tr>
              </thead>
              <tbody>
                {data.suggestions.map((suggestion) => (
                  <tr key={suggestion.rosterMemberId} className="border-t border-slate-100">
                    <td className="px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={selected.has(suggestion.rosterMemberId)}
                        onChange={() => toggleSuggestion(suggestion.rosterMemberId)}
                        disabled={busy}
                        aria-label={`Save GitHub mapping for ${suggestion.rosterName}`}
                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                    </td>
                    <td className="px-3 py-2.5 font-medium text-slate-900">{suggestion.rosterName}</td>
                    <td className="px-3 py-2.5 text-slate-600">{suggestion.rosterEmail}</td>
                    <td className="px-3 py-2.5 text-slate-700">
                      @{suggestion.githubLogin}
                      <span className="block text-xs text-slate-400">{suggestion.githubEmail}</span>
                    </td>
                    <td className="px-3 py-2.5">{sourceBadge(suggestion.source)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-slate-500">
          Saving only updates this app&apos;s roster — not GitHub.
        </p>
      </section>

      <section className="rounded-xl bg-white p-6 shadow-sm">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-900">Link manually</h2>
        <p className="mt-1 text-sm text-slate-500">
          Use this when org email lookup is blocked or emails do not match. Enter the GitHub username
          (login) for a roster member.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Roster member</label>
            <select
              value={manualMemberId}
              onChange={(e) => setManualMemberId(e.target.value)}
              disabled={busy}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Select…</option>
              {manualCandidates.map((member) => (
                <option key={member.id} value={String(member.id)}>
                  {member.name}
                  {member.email ? ` (${member.email})` : ""}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">GitHub login</label>
            <input
              type="text"
              value={manualLogin}
              onChange={(e) => setManualLogin(e.target.value)}
              disabled={busy}
              placeholder="e.g. gabesx"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <button
            type="button"
            onClick={() => void saveManualLink()}
            disabled={busy || !manualMemberId || !manualLogin.trim()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            Link
          </button>
        </div>
      </section>

      <section className="rounded-xl bg-white p-6 shadow-sm">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-900">Already linked</h2>
        {data.linked.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No roster members are linked to GitHub yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100">
            {data.linked.map((member) => (
              <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium text-slate-900">{member.name}</p>
                  <p className="text-sm text-slate-500">
                    {member.email ?? "No email"} · @{member.githubLogin}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => unlink(member.id)}
                  disabled={busy}
                  className="rounded-lg border border-red-200 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  Unlink
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl bg-white p-6 shadow-sm">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-900">
          Unmatched GitHub
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Link identities that did not auto-match by email to an unlinked roster member.
        </p>
        {data.unmatchedGithub.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No unmatched GitHub identities.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100">
            {data.unmatchedGithub.map((identity) => {
              const selectedId = unmatchedLinks[identity.login] ?? "";
              return (
                <li
                  key={identity.login}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0 text-sm text-slate-700">
                    <span className="font-medium">@{identity.login}</span> ·{" "}
                    {identity.email ?? "No email"} {sourceBadge(identity.source)}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedId}
                      onChange={(e) =>
                        setUnmatchedLinks((previous) => ({
                          ...previous,
                          [identity.login]: e.target.value,
                        }))
                      }
                      disabled={busy || manualCandidates.length === 0}
                      aria-label={`Roster member for @${identity.login}`}
                      className="min-w-[12rem] rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                    >
                      <option value="">Select…</option>
                      {manualCandidates.map((member) => (
                        <option key={member.id} value={String(member.id)}>
                          {member.name}
                          {member.email ? ` (${member.email})` : ""}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void linkUnmatched(identity)}
                      disabled={busy || !selectedId}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      Link
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rounded-xl bg-white p-6 shadow-sm">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-900">
          Roster without email / unmatched
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Add or correct roster email addresses in{" "}
          <a href="/settings/squad" className="font-medium text-indigo-700 underline">
            Team Roster
          </a>{" "}
          to create future suggestions.
        </p>
        {data.unmatchedRoster.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">All roster members are matched or linked.</p>
        ) : (
          <ul className="mt-3 space-y-2 text-sm text-slate-700">
            {data.unmatchedRoster.map((member) => (
              <li key={member.id}>
                <span className="font-medium">{member.name}</span> · {member.email ?? "No email"}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
