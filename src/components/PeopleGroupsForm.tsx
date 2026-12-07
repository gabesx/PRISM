"use client";

import { useId, useState } from "react";
import type { PersonMerge } from "@/lib/performance/personMerges";
import type { MergeDetail } from "@/lib/performance/workloadAnalysisStore";

type Person = { id: number; name: string; email: string | null; isActive: boolean };
type Group = { key: number; members: string[]; main: string };

const SELECT =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400";

// Group keys are only React identity and must never reach the HTML: this counter is shared by every server render, so it differs from
// the browser's (a radio named after it caused a hydration mismatch). Names come from useId and the group's position instead.
let nextKey = 1;
const toGroups = (merges: PersonMerge[]): Group[] =>
  merges.map((m) => ({ key: nextKey++, members: [String(m.primaryId), ...m.aliasIds.map(String)], main: String(m.primaryId) }));

/**
 * People groups: one person with several Jira accounts (e.g. an early account opened with a personal email, and the company one) is a
 * group, and the Workload Analysis counts the group as one person on every tab. The main account is the one whose form, First Join /
 * Resign Date, sign-offs and name are used; the other accounts add their issues and leave to it and are no longer listed on their own.
 */
export default function PeopleGroupsForm({ initial, initialDetails, people }: { initial: PersonMerge[]; initialDetails: MergeDetail[]; people: Person[] }) {
  const uid = useId();
  const [groups, setGroups] = useState<Group[]>(() => toGroups(initial));
  const [details, setDetails] = useState<MergeDetail[]>(initialDetails);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);

  const byId = new Map(people.map((p) => [String(p.id), p]));
  const label = (p: Person) => `${p.name}${p.email ? ` · ${p.email}` : ""}${p.isActive ? "" : " (inactive)"}`;

  // An account can only be in one group, once: what is used anywhere else is not offered again.
  function options(current: string) {
    const used = new Set(groups.flatMap((g) => g.members.filter(Boolean)));
    used.delete(current);
    return people.filter((p) => !used.has(String(p.id)));
  }

  const change = (next: Group[]) => {
    setGroups(next);
    setDirty(true);
    setStatus(null);
  };
  const update = (key: number, patch: Partial<Group>) => change(groups.map((g) => (g.key === key ? { ...g, ...patch } : g)));
  const setMember = (g: Group, i: number, value: string) =>
    update(g.key, { members: g.members.map((m, j) => (j === i ? value : m)), main: g.main === g.members[i] ? value : g.main });
  const removeMember = (g: Group, i: number) => {
    const members = g.members.filter((_, j) => j !== i);
    update(g.key, { members, main: g.main === g.members[i] ? members.find(Boolean) ?? "" : g.main });
  };

  const groupName = (g: Group) => byId.get(g.main)?.name ?? "New group";
  const filled = (g: Group) => g.members.filter(Boolean);
  const incomplete = (g: Group) => filled(g).length < 2;

  async function save() {
    setSaving(true);
    setStatus(null);
    try {
      const merges = groups
        .filter((g) => !incomplete(g))
        .map((g) => {
          const members = filled(g);
          const primary = members.includes(g.main) ? g.main : members[0];
          return { primaryId: Number(primary), aliasIds: members.filter((m) => m !== primary).map(Number) };
        });
      const res = await fetch("/api/settings/workload-analysis/merges", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ merges }),
      });
      // A server error can answer with a page, not JSON: that is not a network problem.
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setStatus({ ok: false, text: data?.message ?? `The server could not save (error ${res.status}). Please try again, or tell an administrator.` });
      } else {
        setGroups(toGroups(data.merges));
        setDetails(data.details ?? []);
        setDirty(false);
        setStatus({ ok: true, text: "Saved in the database. The Workload Analysis now counts each group as one person, and keeps doing so." });
      }
    } catch {
      setStatus({ ok: false, text: "Network error. Please try again." });
    } finally {
      setSaving(false);
    }
  }

  const skipped = groups.filter(incomplete).length;

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl shadow-sm px-6 py-5 space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Groups</h2>
          <p className="text-sm text-slate-500 mt-1 max-w-3xl">
            Put all of one person&rsquo;s accounts in a group. Tick <b>Main</b> on the account whose form, First Join / Resign Date, sign-offs and name
            should be used. The other accounts add their issues and leave to it and are no longer listed on their own.
          </p>
        </div>

        {groups.length === 0 && <p className="text-sm text-slate-500">No groups yet.</p>}

        <div className="space-y-3">
          {groups.map((g, gi) => (
            <fieldset key={g.key} className="rounded-xl border border-slate-200">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-xl bg-slate-50 px-4 py-2.5">
                <legend className="sr-only">Group {groupName(g)}</legend>
                <span className="text-sm font-semibold text-slate-900" aria-hidden>{groupName(g)}</span>
                <span className="flex items-center gap-3 text-xs text-slate-500">
                  {incomplete(g) ? <span className="text-amber-700">Needs at least two accounts</span> : `${filled(g).length} accounts, counted as one person`}
                  <button type="button" onClick={() => change(groups.filter((x) => x.key !== g.key))} className="rounded px-2 py-1 text-red-700 hover:bg-red-50">
                    Remove group
                  </button>
                </span>
              </div>
              <div className="space-y-2 p-4">
                {g.members.map((m, i) => (
                  <div key={i} className="grid items-center gap-3 sm:grid-cols-[5.5rem_minmax(0,1fr)_auto]">
                    <label className={`flex items-center gap-1.5 text-sm ${m ? "cursor-pointer text-slate-700" : "text-slate-300"}`}>
                      <input
                        type="radio"
                        name={`${uid}-main-${gi}`}
                        checked={m !== "" && g.main === m}
                        disabled={m === ""}
                        onChange={() => update(g.key, { main: m })}
                        className="h-4 w-4 accent-indigo-600"
                      />
                      Main
                    </label>
                    <select aria-label={`Account ${i + 1}`} value={m} onChange={(e) => setMember(g, i, e.target.value)} className={SELECT}>
                      <option value="">Select an account…</option>
                      {options(m).map((p) => (
                        <option key={p.id} value={p.id}>{label(p)}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => removeMember(g, i)}
                      aria-label={`Remove account ${i + 1} from this group`}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50"
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => update(g.key, { members: [...g.members, ""] })}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-indigo-700 hover:bg-indigo-50"
                >
                  + Add account
                </button>
              </div>
            </fieldset>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => change([...groups, { key: nextKey++, members: ["", ""], main: "" }])}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
          >
            + New group
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || !dirty}
            className={`rounded-lg px-5 py-2 text-sm font-semibold text-white disabled:opacity-60 ${dirty ? "bg-indigo-600 hover:bg-indigo-700" : "bg-slate-400"}`}
          >
            {saving ? "Saving…" : "Save groups"}
          </button>
          {dirty && <span role="status" className="text-xs font-medium text-amber-600">Unsaved changes{skipped > 0 ? ` (${skipped} group${skipped === 1 ? "" : "s"} with fewer than two accounts will not be saved)` : ""}</span>}
          {!dirty && status && (
            <span role={status.ok ? "status" : "alert"} className={`text-xs font-medium ${status.ok ? "text-slate-600" : "text-red-600"}`}>{status.text}</span>
          )}
          {dirty && status && !status.ok && <span role="alert" className="text-xs font-medium text-red-600">{status.text}</span>}
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm px-6 py-5">
        <h2 className="text-lg font-semibold text-slate-900">Who&rsquo;s whose account</h2>
        {details.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500">No account is in a group yet.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">Account</th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">Counts as (main account)</th>
                  <th scope="col" className="py-1.5 font-semibold">Grouped</th>
                </tr>
              </thead>
              <tbody>
                {details.map((d) => (
                  <tr key={d.aliasId} className="border-t border-slate-100 align-top">
                    <td className="py-1.5 pr-3">
                      {d.aliasName}
                      {d.aliasEmail && <span className="block text-xs text-slate-500">{d.aliasEmail}{d.aliasActive ? "" : " · inactive"}</span>}
                    </td>
                    <td className="py-1.5 pr-3">
                      <span aria-hidden className="mr-1 text-slate-400">→</span>
                      <b>{d.primaryName}</b>
                      {d.primaryEmail && <span className="block pl-4 text-xs text-slate-500">{d.primaryEmail}</span>}
                    </td>
                    <td className="py-1.5 text-xs text-slate-500">
                      {new Date(d.mergedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                      {d.mergedBy ? ` · by ${d.mergedBy}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
