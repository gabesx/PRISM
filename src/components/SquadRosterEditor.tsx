"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";

type Member = {
  id: number;
  name: string;
  jiraAccountId: string | null;
  email: string | null;
  division: string;
  tribe: string | null;
  squad: string | null;
};

type JiraUserOption = {
  id: number;
  name: string;
  jiraAccountId: string | null;
  email: string | null;
  role: string | null;
  tribe: string | null;
  squad: string | null;
};

export type SquadRosterEditorProps = {
  initialMembers: Member[];
  jiraUsers: JiraUserOption[];
  jiraConfigured: boolean;
  /** The app account with the same email, by roster member id (Settings > Users links here). */
  accountLinks?: Record<number, { id: number; name: string; roleLabel: string }>;
};

type Draft = {
  name: string;
  jiraAccountId: string;
  email: string;
  division: string;
  tribe: string;
  squad: string;
};

type JiraGroup = { id: string; name: string };
type StagedMember = Draft & { active: boolean };

type BulkPatch = {
  division: string;
  tribe: string;
  squad: string;
};

const EMPTY: Draft = { name: "", jiraAccountId: "", email: "", division: "", tribe: "", squad: "" };
const EMPTY_BULK: BulkPatch = { division: "", tribe: "", squad: "" };
const PAGE_SIZE = 25;

function uniqueSorted(values: (string | null | undefined)[]): string[] {
  return [...new Set(values.map((v) => (v ?? "").trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  );
}

export default function SquadRosterEditor({ initialMembers, jiraUsers, jiraConfigured, accountLinks = {} }: SquadRosterEditorProps) {
  const focusMemberId = Number(useSearchParams().get("member"));
  const [members, setMembers] = useState<Member[]>(initialMembers);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [edits, setEdits] = useState<Record<number, Draft>>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  // List UX: filters, pagination, multi-select
  const [filterDivision, setFilterDivision] = useState("");
  const [filterTribe, setFilterTribe] = useState("");
  const [filterSquad, setFilterSquad] = useState("");
  // Arriving from Settings > Users (?member=<id>) opens the page that person is on (no filters are set yet, so it is their position in the list).
  const [page, setPage] = useState(() => {
    const idx = initialMembers.findIndex((m) => m.id === focusMemberId);
    return idx < 0 ? 1 : Math.floor(idx / PAGE_SIZE) + 1;
  });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkPatch, setBulkPatch] = useState<BulkPatch>(EMPTY_BULK);

  // Atlassian Teams prefill (admin.atlassian.com → Teams)
  const [groups, setGroups] = useState<JiraGroup[] | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<JiraGroup | null>(null);
  const [staged, setStaged] = useState<StagedMember[]>([]);
  const [groupBusy, setGroupBusy] = useState(false);
  const [groupStatus, setGroupStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  async function loadGroups() {
    setGroupBusy(true);
    setGroupStatus(null);
    try {
      const res = await fetch("/api/settings/jira/teams");
      const data = await res.json();
      if (res.ok && data.success) setGroups(data.teams);
      else setGroupStatus({ ok: false, msg: data.message ?? "Could not load Atlassian teams." });
    } catch {
      setGroupStatus({ ok: false, msg: "Network error loading Atlassian teams." });
    } finally {
      setGroupBusy(false);
    }
  }

  async function loadGroupMembers(teamId: string) {
    const group = groups?.find((g) => g.id === teamId) ?? null;
    setSelectedGroup(group);
    setStaged([]);
    setGroupStatus(null);
    if (!group) return;
    setGroupBusy(true);
    try {
      const res = await fetch(`/api/settings/jira/teams?teamId=${encodeURIComponent(teamId)}`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        setGroupStatus({ ok: false, msg: data.message ?? "Could not load team members." });
        return;
      }
      // Default division + squad to the team name; skip people already rostered.
      const rosteredAccounts = new Set(members.map((m) => m.jiraAccountId).filter(Boolean));
      const rows: StagedMember[] = (data.members as {
        accountId: string;
        displayName: string;
        email: string | null;
        active: boolean;
      }[]).map((m) => ({
        name: m.displayName,
        jiraAccountId: m.accountId,
        email: m.email ?? "",
        division: group.name,
        tribe: "",
        squad: group.name,
        active: !rosteredAccounts.has(m.accountId),
      }));
      setStaged(rows);
      if (rows.length === 0) setGroupStatus({ ok: false, msg: "That team has no members." });
    } catch {
      setGroupStatus({ ok: false, msg: "Network error loading team members." });
    } finally {
      setGroupBusy(false);
    }
  }

  async function importStaged() {
    const toImport = staged.filter((s) => s.active && s.name.trim() && s.division.trim());
    if (toImport.length === 0) return;
    setGroupBusy(true);
    setGroupStatus(null);
    try {
      const res = await fetch("/api/settings/squad-roster", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ members: toImport }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setGroupStatus({
          ok: true,
          msg: `Imported ${data.created} new, updated ${data.updated}. Refreshing…`,
        });
        setTimeout(() => window.location.reload(), 600);
      } else {
        setGroupStatus({ ok: false, msg: data.message ?? "Import failed." });
      }
    } catch {
      setGroupStatus({ ok: false, msg: "Network error during import." });
    } finally {
      setGroupBusy(false);
    }
  }

  const divisions = useMemo(
    () => [...new Set(["QA", ...members.map((m) => m.division)])].sort(),
    [members]
  );
  const filterDivisions = useMemo(() => uniqueSorted(members.map((m) => m.division)), [members]);
  const filterTribes = useMemo(() => uniqueSorted(members.map((m) => m.tribe)), [members]);
  const filterSquads = useMemo(() => uniqueSorted(members.map((m) => m.squad)), [members]);

  const filtered = useMemo(() => {
    return members.filter((m) => {
      if (filterDivision && m.division !== filterDivision) return false;
      if (filterTribe && (m.tribe ?? "") !== filterTribe) return false;
      if (filterSquad && (m.squad ?? "") !== filterSquad) return false;
      return true;
    });
  }, [members, filterDivision, filterTribe, filterSquad]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const pageMembers = filtered.slice(pageStart, pageStart + PAGE_SIZE);
  const pageIds = pageMembers.map((m) => m.id);

  // ...and bring them into view.
  useEffect(() => {
    if (!Number.isInteger(focusMemberId)) return;
    const t = setTimeout(() => document.getElementById(`member-${focusMemberId}`)?.scrollIntoView({ block: "center" }), 50);
    return () => clearTimeout(t);
  }, [focusMemberId]);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const somePageSelected = pageIds.some((id) => selected.has(id));

  const unrostered = useMemo(() => {
    const byAccount = new Set(members.map((m) => m.jiraAccountId).filter(Boolean));
    const byName = new Set(members.map((m) => m.name.toLowerCase()));
    return jiraUsers.filter(
      (j) => !(j.jiraAccountId && byAccount.has(j.jiraAccountId)) && !byName.has(j.name.toLowerCase())
    );
  }, [members, jiraUsers]);

  function setFilter(kind: "division" | "tribe" | "squad", value: string) {
    if (kind === "division") setFilterDivision(value);
    if (kind === "tribe") setFilterTribe(value);
    if (kind === "squad") setFilterSquad(value);
    setPage(1);
  }

  function toggleSelected(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectPage() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allPageSelected) {
        for (const id of pageIds) next.delete(id);
      } else {
        for (const id of pageIds) next.add(id);
      }
      return next;
    });
  }

  function clearSelection() {
    setSelected(new Set());
    setBulkOpen(false);
    setBulkPatch(EMPTY_BULK);
  }

  function prefillFromJiraUser(idStr: string) {
    const ju = jiraUsers.find((j) => String(j.id) === idStr);
    if (!ju) return;
    setDraft({
      name: ju.name,
      jiraAccountId: ju.jiraAccountId ?? "",
      email: ju.email ?? "",
      division: ju.role ?? "",
      tribe: ju.tribe ?? "",
      squad: ju.squad ?? "",
    });
  }

  async function save(member: Partial<Member> & Draft) {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings/squad-roster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(member),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setStatus({ ok: false, msg: data.message ?? "Save failed." });
        return null;
      }
      setStatus({ ok: true, msg: "Saved — performance cache invalidated." });
      return data.member as Member;
    } catch {
      setStatus({ ok: false, msg: "Network error." });
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function handleAdd() {
    const saved = await save(draft);
    if (saved) {
      setMembers((m) => [...m, saved].sort((a, b) => a.name.localeCompare(b.name)));
      setDraft(EMPTY);
    }
  }

  async function handleUpdate(id: number) {
    const edit = edits[id];
    if (!edit) return;
    const saved = await save({ id, ...edit });
    if (saved) {
      setMembers((m) => m.map((x) => (x.id === id ? saved : x)));
      setEdits((e) => {
        const next = { ...e };
        delete next[id];
        return next;
      });
    }
  }

  async function handleDelete(id: number) {
    if (
      !confirm(
        "Remove this member from the app roster only?\n\nThis does not remove them from Atlassian."
      )
    ) {
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch(`/api/settings/squad-roster?id=${id}`, { method: "DELETE" });
      const data = await res.json();
      if (res.ok && data.success) {
        setMembers((m) => m.filter((x) => x.id !== id));
        setSelected((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        setStatus({ ok: true, msg: "Removed from roster (Atlassian unchanged)." });
      } else {
        setStatus({ ok: false, msg: data.message ?? "Delete failed." });
      }
    } catch {
      setStatus({ ok: false, msg: "Network error." });
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkDelete() {
    const ids = [...selected];
    if (ids.length === 0) return;
    if (
      !confirm(
        `Remove ${ids.length} member(s) from the app roster only?\n\nThis does not remove them from Atlassian.`
      )
    ) {
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings/squad-roster", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const removed = new Set(ids);
        setMembers((m) => m.filter((x) => !removed.has(x.id)));
        clearSelection();
        setStatus({
          ok: true,
          msg: `Removed ${data.deleted} from roster (Atlassian unchanged).`,
        });
      } else {
        setStatus({ ok: false, msg: data.message ?? "Bulk remove failed." });
      }
    } catch {
      setStatus({ ok: false, msg: "Network error." });
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkUpdate() {
    const ids = [...selected];
    if (ids.length === 0) return;
    const payload: Record<string, unknown> = { ids };
    if (bulkPatch.division.trim()) payload.division = bulkPatch.division.trim();
    if (bulkPatch.tribe.trim()) payload.tribe = bulkPatch.tribe.trim();
    if (bulkPatch.squad.trim()) payload.squad = bulkPatch.squad.trim();

    if (!payload.division && !payload.tribe && !payload.squad) {
      setStatus({ ok: false, msg: "Fill at least one field to apply to the selection." });
      return;
    }

    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings/squad-roster", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const updated = new Map((data.members as Member[]).map((m) => [m.id, m]));
        setMembers((list) => list.map((m) => updated.get(m.id) ?? m));
        clearSelection();
        setStatus({
          ok: true,
          msg: `Updated ${data.updated} member(s) — performance cache invalidated.`,
        });
      } else {
        setStatus({ ok: false, msg: data.message ?? "Bulk update failed." });
      }
    } catch {
      setStatus({ ok: false, msg: "Network error." });
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    "w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500";
  const selectCls = inputCls + " max-w-[12rem]";

  return (
    <div className="space-y-4">
      <datalist id="roster-divisions">
        {divisions.map((d) => (
          <option key={d} value={d} />
        ))}
      </datalist>

      {/* Prefill from a Jira group / team */}
      <section className="bg-white rounded-xl shadow-sm p-6 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">
              Import from Atlassian team
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Pull an Atlassian team&apos;s members (admin.atlassian.com → Teams) straight into
              the roster — division and squad default to the team name (editable before import).
            </p>
          </div>
          {jiraConfigured && groups === null && (
            <button
              onClick={loadGroups}
              disabled={groupBusy}
              className="rounded-lg border border-indigo-300 bg-indigo-50 px-4 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-60"
            >
              {groupBusy ? "Loading…" : "Load Atlassian teams"}
            </button>
          )}
        </div>

        {!jiraConfigured && (
          <p className="text-sm text-amber-600">
            Jira isn&apos;t configured. Add credentials, the organization ID, and enable the
            integration in <a href="/settings" className="underline">Settings → General</a> to
            import from Atlassian teams.
          </p>
        )}

        {jiraConfigured && groups !== null && (
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-sm font-medium text-slate-700">Team</label>
            <select
              value={selectedGroup?.id ?? ""}
              onChange={(e) => loadGroupMembers(e.target.value)}
              disabled={groupBusy}
              className={inputCls + " max-w-xs"}
            >
              <option value="">— choose a team —</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </select>
            {groups.length === 0 && (
              <span className="text-sm text-slate-400">No teams found in the organization.</span>
            )}
          </div>
        )}

        {staged.length > 0 && (
          <div className="space-y-3">
            <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-200">
              <table className="w-full text-sm">
                <thead className="text-[11px] uppercase tracking-wide text-slate-500 bg-slate-50 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold">Import</th>
                    <th className="px-3 py-2 text-left font-semibold">Name</th>
                    <th className="px-3 py-2 text-left font-semibold">Email</th>
                    <th className="px-3 py-2 text-left font-semibold">Division</th>
                    <th className="px-3 py-2 text-left font-semibold">Tribe</th>
                    <th className="px-3 py-2 text-left font-semibold">Squad</th>
                  </tr>
                </thead>
                <tbody>
                  {staged.map((s, i) => (
                    <tr key={s.jiraAccountId} className="border-t border-slate-100">
                      <td className="px-3 py-1.5">
                        <input
                          type="checkbox"
                          checked={s.active}
                          onChange={(e) =>
                            setStaged((rows) =>
                              rows.map((r, j) => (j === i ? { ...r, active: e.target.checked } : r))
                            )
                          }
                          className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                      </td>
                      <td className="px-3 py-1.5 font-medium text-slate-900">{s.name}</td>
                      <td className="px-3 py-1.5">
                        <input
                          value={s.email}
                          onChange={(e) =>
                            setStaged((rows) =>
                              rows.map((r, j) => (j === i ? { ...r, email: e.target.value } : r))
                            )
                          }
                          className={inputCls}
                        />
                      </td>
                      <td className="px-3 py-1.5">
                        <input
                          value={s.division}
                          list="roster-divisions"
                          onChange={(e) =>
                            setStaged((rows) =>
                              rows.map((r, j) => (j === i ? { ...r, division: e.target.value } : r))
                            )
                          }
                          className={inputCls}
                        />
                      </td>
                      <td className="px-3 py-1.5">
                        <input
                          value={s.tribe}
                          onChange={(e) =>
                            setStaged((rows) =>
                              rows.map((r, j) => (j === i ? { ...r, tribe: e.target.value } : r))
                            )
                          }
                          className={inputCls}
                        />
                      </td>
                      <td className="px-3 py-1.5">
                        <input
                          value={s.squad}
                          onChange={(e) =>
                            setStaged((rows) =>
                              rows.map((r, j) => (j === i ? { ...r, squad: e.target.value } : r))
                            )
                          }
                          className={inputCls}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button
              onClick={importStaged}
              disabled={groupBusy || staged.every((s) => !s.active)}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {groupBusy
                ? "Importing…"
                : `Import ${staged.filter((s) => s.active).length} member(s) from "${selectedGroup?.name}"`}
            </button>
          </div>
        )}

        {groupStatus && (
          <p className={`text-sm ${groupStatus.ok ? "text-emerald-700" : "text-red-600"}`}>
            {groupStatus.msg}
          </p>
        )}
      </section>

      {/* Add member */}
      <section className="bg-white rounded-xl shadow-sm p-6 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">Add member manually</h2>
        {unrostered.length > 0 && (
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Prefill from Jira user
            </label>
            <select
              defaultValue=""
              onChange={(e) => prefillFromJiraUser(e.target.value)}
              className={inputCls + " max-w-xs"}
            >
              <option value="">— choose —</option>
              {unrostered.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name}
                  {j.squad ? ` (${j.squad})` : ""}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-6">
          <input
            placeholder="Name *"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            className={inputCls}
          />
          <input
            placeholder="Jira account ID"
            value={draft.jiraAccountId}
            onChange={(e) => setDraft({ ...draft, jiraAccountId: e.target.value })}
            className={inputCls}
          />
          <input
            placeholder="Email"
            value={draft.email}
            onChange={(e) => setDraft({ ...draft, email: e.target.value })}
            className={inputCls}
          />
          <input
            placeholder="Division * (e.g. QA)"
            list="roster-divisions"
            value={draft.division}
            onChange={(e) => setDraft({ ...draft, division: e.target.value })}
            className={inputCls}
          />
          <input
            placeholder="Tribe"
            value={draft.tribe}
            onChange={(e) => setDraft({ ...draft, tribe: e.target.value })}
            className={inputCls}
          />
          <input
            placeholder="Squad"
            value={draft.squad}
            onChange={(e) => setDraft({ ...draft, squad: e.target.value })}
            className={inputCls}
          />
        </div>
        <button
          onClick={handleAdd}
          disabled={busy || !draft.name.trim() || !draft.division.trim()}
          className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          Add to roster
        </button>
      </section>

      {/* Members */}
      <section className="bg-white rounded-xl shadow-sm">
        <div className="px-6 pt-5 pb-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">
              Roster members ({filtered.length}
              {filtered.length !== members.length ? ` of ${members.length}` : ""})
            </h2>
            {status && (
              <span className={`text-sm ${status.ok ? "text-emerald-700" : "text-red-600"}`}>
                {status.msg}
              </span>
            )}
          </div>

          {members.length > 0 && (
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs text-slate-600 space-y-1">
                <span className="block font-medium">Division</span>
                <select
                  value={filterDivision}
                  onChange={(e) => setFilter("division", e.target.value)}
                  className={selectCls}
                >
                  <option value="">All</option>
                  {filterDivisions.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-slate-600 space-y-1">
                <span className="block font-medium">Tribe</span>
                <select
                  value={filterTribe}
                  onChange={(e) => setFilter("tribe", e.target.value)}
                  className={selectCls}
                >
                  <option value="">All</option>
                  {filterTribes.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-slate-600 space-y-1">
                <span className="block font-medium">Squad</span>
                <select
                  value={filterSquad}
                  onChange={(e) => setFilter("squad", e.target.value)}
                  className={selectCls}
                >
                  <option value="">All</option>
                  {filterSquads.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </label>
              {(filterDivision || filterTribe || filterSquad) && (
                <button
                  type="button"
                  onClick={() => {
                    setFilterDivision("");
                    setFilterTribe("");
                    setFilterSquad("");
                    setPage(1);
                  }}
                  className="text-sm text-slate-500 hover:underline pb-1.5"
                >
                  Clear filters
                </button>
              )}
            </div>
          )}

          {selected.size > 0 && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 px-4 py-3 space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm font-medium text-indigo-900">
                  {selected.size} selected
                </span>
                <button
                  type="button"
                  onClick={() => setBulkOpen((o) => !o)}
                  disabled={busy}
                  className="rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-sm font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                >
                  {bulkOpen ? "Hide bulk edit" : "Bulk edit"}
                </button>
                <button
                  type="button"
                  onClick={handleBulkDelete}
                  disabled={busy}
                  className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  Remove selected
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="text-sm text-slate-500 hover:underline"
                >
                  Clear selection
                </button>
                <span className="text-xs text-slate-500">
                  Remove only deletes from this app roster — not Atlassian.
                </span>
              </div>
              {bulkOpen && (
                <div className="space-y-2">
                  <p className="text-xs text-slate-500">
                    Blank fields are left unchanged. Apply only fills what you type.
                  </p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <input
                      placeholder="Division"
                      list="roster-divisions"
                      value={bulkPatch.division}
                      onChange={(e) => setBulkPatch({ ...bulkPatch, division: e.target.value })}
                      className={inputCls}
                    />
                    <input
                      placeholder="Tribe"
                      value={bulkPatch.tribe}
                      onChange={(e) => setBulkPatch({ ...bulkPatch, tribe: e.target.value })}
                      className={inputCls}
                    />
                    <input
                      placeholder="Squad"
                      value={bulkPatch.squad}
                      onChange={(e) => setBulkPatch({ ...bulkPatch, squad: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleBulkUpdate}
                    disabled={busy}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    Apply to {selected.size} member(s)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {members.length === 0 ? (
          <p className="px-6 pb-6 text-sm text-slate-500">
            No members yet. With the <code>squad</code> pool active, an empty roster means
            unrestricted visibility.
          </p>
        ) : filtered.length === 0 ? (
          <p className="px-6 pb-6 text-sm text-slate-500">No members match these filters.</p>
        ) : (
          <>
            <div className="overflow-x-auto border-t border-slate-100">
              <table className="w-full text-sm">
                <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                  <tr className="border-b border-slate-100">
                    <th className="px-3 py-2 text-left font-semibold w-10">
                      <input
                        type="checkbox"
                        checked={allPageSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = somePageSelected && !allPageSelected;
                        }}
                        onChange={toggleSelectPage}
                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        aria-label="Select all on this page"
                      />
                    </th>
                    <th className="px-4 py-2 text-left font-semibold">Name</th>
                    <th className="px-3 py-2 text-left font-semibold">Account ID</th>
                    <th className="px-3 py-2 text-left font-semibold">Email</th>
                    <th className="px-3 py-2 text-left font-semibold">Division</th>
                    <th className="px-3 py-2 text-left font-semibold">Tribe</th>
                    <th className="px-3 py-2 text-left font-semibold">Squad</th>
                    <th className="px-3 py-2 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pageMembers.map((m) => {
                    const edit = edits[m.id];
                    return (
                      <tr key={m.id} id={`member-${m.id}`} className={`border-b border-slate-50 ${m.id === focusMemberId ? "bg-amber-50" : ""}`}>
                        <td className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            checked={selected.has(m.id)}
                            onChange={() => toggleSelected(m.id)}
                            className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                            aria-label={`Select ${m.name}`}
                          />
                        </td>
                        {edit ? (
                          <>
                            <td className="px-4 py-2">
                              <input value={edit.name} onChange={(e) => setEdits({ ...edits, [m.id]: { ...edit, name: e.target.value } })} className={inputCls} />
                            </td>
                            <td className="px-3 py-2">
                              <input value={edit.jiraAccountId} onChange={(e) => setEdits({ ...edits, [m.id]: { ...edit, jiraAccountId: e.target.value } })} className={inputCls} />
                            </td>
                            <td className="px-3 py-2">
                              <input value={edit.email} onChange={(e) => setEdits({ ...edits, [m.id]: { ...edit, email: e.target.value } })} className={inputCls} />
                            </td>
                            <td className="px-3 py-2">
                              <input value={edit.division} list="roster-divisions" onChange={(e) => setEdits({ ...edits, [m.id]: { ...edit, division: e.target.value } })} className={inputCls} />
                            </td>
                            <td className="px-3 py-2">
                              <input value={edit.tribe} onChange={(e) => setEdits({ ...edits, [m.id]: { ...edit, tribe: e.target.value } })} className={inputCls} />
                            </td>
                            <td className="px-3 py-2">
                              <input value={edit.squad} onChange={(e) => setEdits({ ...edits, [m.id]: { ...edit, squad: e.target.value } })} className={inputCls} />
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              <button onClick={() => handleUpdate(m.id)} disabled={busy} className="text-emerald-700 hover:underline text-sm font-medium mr-3">
                                Save
                              </button>
                              <button
                                onClick={() => setEdits((e) => { const n = { ...e }; delete n[m.id]; return n; })}
                                className="text-slate-500 hover:underline text-sm"
                              >
                                Cancel
                              </button>
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="px-4 py-2.5 font-medium text-slate-900">
                              {m.name}
                              <div className="text-xs font-normal text-slate-400">
                                {accountLinks[m.id] ? (
                                  <a href={`/settings/users?account=${accountLinks[m.id].id}`} className="hover:text-emerald-700 hover:underline">
                                    Account: {accountLinks[m.id].roleLabel} →
                                  </a>
                                ) : (
                                  "No account (matched by email)"
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-slate-500 font-mono text-xs">{m.jiraAccountId ?? "—"}</td>
                            <td className="px-3 py-2.5 text-slate-500">{m.email ?? "—"}</td>
                            <td className="px-3 py-2.5">
                              <span className={`rounded-full px-2 py-0.5 text-xs border ${m.division.toLowerCase() === "qa" ? "bg-purple-50 text-purple-700 border-purple-200" : "bg-slate-50 text-slate-600 border-slate-200"}`}>
                                {m.division}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-slate-500">{m.tribe ?? "—"}</td>
                            <td className="px-3 py-2.5 text-slate-500">{m.squad ?? "—"}</td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              <button
                                onClick={() =>
                                  setEdits({
                                    ...edits,
                                    [m.id]: {
                                      name: m.name,
                                      jiraAccountId: m.jiraAccountId ?? "",
                                      email: m.email ?? "",
                                      division: m.division,
                                      tribe: m.tribe ?? "",
                                      squad: m.squad ?? "",
                                    },
                                  })
                                }
                                className="text-indigo-600 hover:underline text-sm font-medium mr-3"
                              >
                                Edit
                              </button>
                              <button onClick={() => handleDelete(m.id)} disabled={busy} className="text-red-600 hover:underline text-sm">
                                Remove
                              </button>
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="px-6 py-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 text-sm text-slate-600">
              <span>
                Showing {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, filtered.length)} of{" "}
                {filtered.length}
              </span>
              {totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40 hover:bg-slate-50"
                  >
                    Previous
                  </button>
                  <span>
                    Page {safePage} of {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40 hover:bg-slate-50"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
