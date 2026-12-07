"use client";

import { useState } from "react";
import type { RoleRowView, RolesPayload } from "@/lib/roles/payload";

const inputCls = "w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500";
const btn = "rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50";
const GROUP_ORDER = ["Performance", "Planning", "Delivery", "Quality", "PRISM", "Settings"];

type Cell = { checked: boolean; editable: boolean; note: string | null; /** Ticked or not, the role's base role cannot open this page, so the box has no effect until a capability allows it. */ noEffect?: boolean };

/** What one cell of the matrix shows and whether it can be changed. Pure, so it is tested without a browser. */
export function cellFor(data: RolesPayload, role: RoleRowView, pageId: string, draftChecked: boolean): Cell {
  const page = data.pages.find((p) => p.id === pageId);
  if (!page) return { checked: false, editable: false, note: null };
  if (role.key === "admin") return { checked: true, editable: false, note: "Admin can open everything" };
  // A capability page: the tick itself grants the matching rights, whatever the base role could open.
  if (page.grants?.length) {
    if (page.grants.length === 1 && page.grants[0] === "prism_access") {
      return { checked: draftChecked, editable: true, note: "Ticking this lets the role open PRISM. Which repositories each person sees is still decided per person in Settings, PRISM Integration (nobody sees any until granted).", noEffect: false };
    }
    if (page.grants.length === 1 && page.grants[0] === "prism_manage") {
      return { checked: draftChecked, editable: true, note: "Ticking this lets the role administer PRISM: the GitHub connection, which repositories are onboarded, and who may open which repository (including themselves). Admin accounts and administration roles stay out of reach.", noEffect: false };
    }
    const what = page.grants.map((g) => (g === "manage_users" ? "add and manage accounts" : g === "manage_roles" ? "manage roles and page access" : "change organisation settings")).join(", ");
    return { checked: draftChecked, editable: true, note: `Ticking this lets the role ${what}. Admin accounts and administration roles stay out of reach.`, noEffect: false };
  }
  // Every other box can be changed. A page the base role cannot open by its own capabilities stays closed whatever is ticked, so say so.
  const noEffect = !(data.baseMenus[role.baseRole] ?? []).includes(pageId);
  return { checked: draftChecked, editable: true, note: noEffect ? `No effect yet: the ${role.baseRole} base role cannot open this page, so it stays closed until a capability allows it` : null, noEffect };
}

export default function RolesAccessManager({ initial }: { initial: RolesPayload }) {
  const [data, setData] = useState<RolesPayload>(initial);
  const [draft, setDraft] = useState<Record<string, Record<string, boolean>>>(() => fromEffective(initial));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [create, setCreate] = useState({ label: "", baseRole: "manager", copyFrom: "" });
  const [editing, setEditing] = useState<{ key: string; label: string; baseRole: string } | null>(null);

  function fromEffective(d: RolesPayload) {
    return Object.fromEntries(d.roles.map((r) => [r.key, { ...r.effective }]));
  }
  const dirty = (r: RoleRowView) => Object.entries(draft[r.key] ?? {}).filter(([id, v]) => cellFor(data, r, id, v).editable && v !== r.effective[id]);
  const totalDirty = data.roles.reduce((n, r) => n + dirty(r).length, 0);

  async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; message?: string }> {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await res.json().catch(() => ({}));
    return { ok: res.ok && j.success !== false, message: j.message };
  }
  async function reload() {
    const res = await fetch("/api/settings/roles", { cache: "no-store" });
    const j = await res.json();
    if (res.ok && j.success) {
      const next: RolesPayload = { roles: j.roles, pages: j.pages, baseMenus: j.baseMenus, customBases: j.customBases };
      setData(next);
      setDraft(fromEffective(next));
    }
  }
  async function run(label: string, fn: () => Promise<{ ok: boolean; message?: string }>) {
    setBusy(true);
    setStatus(null);
    try {
      const r = await fn();
      if (!r.ok) setStatus({ ok: false, msg: r.message ?? "Request failed." });
      else { setStatus({ ok: true, msg: label }); await reload(); }
    } catch {
      setStatus({ ok: false, msg: "Network error. Nothing was changed." });
    } finally {
      setBusy(false);
    }
  }

  const saveMatrix = () => run("Page access saved.", async () => {
    for (const r of data.roles) {
      const changes = Object.fromEntries(dirty(r));
      if (Object.keys(changes).length === 0) continue;
      const res = await call(`/api/settings/roles/${encodeURIComponent(r.key)}`, "PATCH", { pages: changes });
      if (!res.ok) return { ok: false, message: `${r.label}: ${res.message ?? "could not save"}` };
    }
    return { ok: true };
  });
  const createRole = () => run("Role created.", async () => {
    const res = await call("/api/settings/roles", "POST", { label: create.label, baseRole: create.baseRole, ...(create.copyFrom ? { copyFrom: create.copyFrom } : {}) });
    if (res.ok) setCreate({ label: "", baseRole: "manager", copyFrom: "" });
    return res;
  });
  const saveEdit = () => editing && run("Role updated.", async () => {
    const res = await call(`/api/settings/roles/${encodeURIComponent(editing.key)}`, "PATCH", { label: editing.label, baseRole: editing.baseRole });
    if (res.ok) setEditing(null);
    return res;
  });
  const remove = (r: RoleRowView) => {
    if (!window.confirm(`Delete the role "${r.label}"? This cannot be undone.`)) return;
    void run("Role deleted.", () => call(`/api/settings/roles/${encodeURIComponent(r.key)}`, "DELETE"));
  };

  const groups = GROUP_ORDER.map((g) => ({ group: g, pages: data.pages.filter((p) => p.group === g) })).filter((g) => g.pages.length > 0);
  const roleHeader = (r: RoleRowView) => (r.builtin ? r.label : `${r.label}`);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Roles &amp; Access</h1>
        <p className="text-sm text-slate-500 mt-1 max-w-3xl">
          Choose which pages each role can open, and create your own roles. A role decides which <strong>pages</strong> a person can open; what they can see or change is
          still decided by their capabilities and visibility scope. A custom role is based on Manager, Supervisor or User and inherits that role&apos;s capabilities, so it can only
          open pages its base role can. Admin always has access to everything.
        </p>
      </div>

      {status && (
        <p role="status" className={`rounded-lg border p-3 text-sm ${status.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-800"}`}>{status.msg}</p>
      )}

      <section aria-labelledby="roles-heading" className="bg-white rounded-xl shadow-sm p-5 space-y-4">
        <h2 id="roles-heading" className="text-base font-semibold text-slate-900">Roles</h2>
        <ul className="divide-y divide-slate-100">
          {data.roles.map((r) => (
            <li key={r.key} className="flex flex-wrap items-center gap-3 py-2.5">
              {editing?.key === r.key ? (
                <div className="flex flex-wrap items-center gap-2">
                  <input aria-label="Role name" value={editing.label} onChange={(e) => setEditing({ ...editing, label: e.target.value })} className={inputCls + " max-w-[14rem]"} />
                  <select aria-label="Based on" value={editing.baseRole} onChange={(e) => setEditing({ ...editing, baseRole: e.target.value })} className={inputCls + " max-w-[10rem]"}>
                    {data.customBases.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                  <button type="button" onClick={saveEdit} disabled={busy} className={btn + " bg-emerald-600 text-white hover:bg-emerald-700"}>Save</button>
                  <button type="button" onClick={() => setEditing(null)} className={btn + " border border-slate-300 text-slate-700"}>Cancel</button>
                </div>
              ) : (
                <>
                  <span className="font-medium text-slate-900 min-w-[8rem]">{r.label}</span>
                  <span className="rounded-full border border-slate-200 px-2 py-0.5 text-xs text-slate-600">{r.builtin ? "Built-in" : `Custom, based on ${r.baseRole}`}</span>
                  <span className="text-xs text-slate-500">{r.userCount} account{r.userCount === 1 ? "" : "s"}</span>
                  <span className="ml-auto flex gap-2">
                    {!r.builtin && <button type="button" onClick={() => setEditing({ key: r.key, label: r.label, baseRole: r.baseRole })} className={btn + " border border-slate-300 text-slate-700"}>Edit</button>}
                    {!r.builtin && (
                      <button type="button" onClick={() => remove(r)} disabled={busy || r.userCount > 0} title={r.userCount > 0 ? "Move its accounts to another role first" : undefined}
                        className={btn + " border border-red-300 text-red-700"}>Delete</button>
                    )}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
        <form onSubmit={(e) => { e.preventDefault(); void createRole(); }} className="grid gap-2 sm:grid-cols-[1fr_10rem_12rem_auto] items-end border-t border-slate-100 pt-4">
          <label className="text-xs text-slate-600">New role name
            <input value={create.label} onChange={(e) => setCreate({ ...create, label: e.target.value })} placeholder="e.g. Release captains" className={inputCls + " mt-1"} />
          </label>
          <label className="text-xs text-slate-600">Based on
            <select value={create.baseRole} onChange={(e) => setCreate({ ...create, baseRole: e.target.value })} className={inputCls + " mt-1"}>
              {data.customBases.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </label>
          <label className="text-xs text-slate-600">Start from
            <select value={create.copyFrom} onChange={(e) => setCreate({ ...create, copyFrom: e.target.value })} className={inputCls + " mt-1"}>
              <option value="">No pages</option>
              {data.roles.filter((r) => r.key !== "admin").map((r) => <option key={r.key} value={r.key}>Copy {r.label}</option>)}
            </select>
          </label>
          <button type="submit" disabled={busy || create.label.trim().length < 2} className={btn + " bg-emerald-600 text-white hover:bg-emerald-700"}>Create role</button>
        </form>
      </section>

      <section aria-labelledby="matrix-heading" className="bg-white rounded-xl shadow-sm p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="matrix-heading" className="text-base font-semibold text-slate-900">Page access</h2>
          <button type="button" onClick={saveMatrix} disabled={busy || totalDirty === 0} className={btn + " bg-emerald-600 text-white hover:bg-emerald-700"}>
            {totalDirty === 0 ? "No changes" : `Save ${totalDirty} change${totalDirty === 1 ? "" : "s"}`}
          </button>
        </div>
        <p className="text-xs text-slate-500 mt-1">Tick or untick any box, for example to close a page that is still being built. Admin cannot be changed. A box with an amber dot has <strong>no effect yet</strong>: the role&apos;s base role cannot open that page, so it stays closed until a capability allows it.</p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500">
                <th scope="col" className="py-2 pr-4 font-medium">Page</th>
                {data.roles.map((r) => <th key={r.key} scope="col" className="px-3 py-2 text-center font-medium whitespace-nowrap">{roleHeader(r)}</th>)}
              </tr>
            </thead>
            {groups.map(({ group, pages }) => (
              <tbody key={group}>
                <tr><th colSpan={data.roles.length + 1} scope="colgroup" className="bg-slate-50 px-2 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-600">{group}</th></tr>
                {pages.map((p) => (
                  <tr key={p.id} className="border-t border-slate-100">
                    <th scope="row" className="py-2 pr-4 text-left font-normal text-slate-800">
                      {p.label}
                      <span className="block text-xs text-slate-400">{p.hint}</span>
                    </th>
                    {data.roles.map((r) => {
                      const c = cellFor(data, r, p.id, draft[r.key]?.[p.id] ?? false);
                      return (
                        <td key={r.key} className="px-3 py-2 text-center">
                          <span className="inline-flex items-center gap-1" title={c.note ?? undefined}>
                            <input
                              type="checkbox"
                              checked={c.checked}
                              disabled={!c.editable || busy}
                              aria-label={`${r.label}: ${p.label}`}
                              onChange={(e) => setDraft({ ...draft, [r.key]: { ...draft[r.key], [p.id]: e.target.checked } })}
                              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 disabled:opacity-40"
                            />
                            {c.noEffect && <span aria-label="No effect yet" className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </section>
    </div>
  );
}
