"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { requestJson } from "./api";
import { useUnsaved } from "./settings/unsaved";
import { SETTINGS_BUTTON_CLASS, SETTINGS_INPUT_CLASS, SettingsSectionCard } from "@/components/prism/SettingsUi";

type Account = { id: number; name: string; email: string };
type Person = { id: number; name: string; userId: number | null; userName: string | null; inUse: number };

/** The accounts to offer for this person: the free ones and their own. Theirs is kept even when it is not in the list (inactive, or past the list's limit): without it the menu would claim "Not linked". */
export function accountOptions(person: Person, accounts: Account[], taken: ReadonlySet<number | null>): { id: number; label: string }[] {
  const options = accounts.filter((a) => a.id === person.userId || !taken.has(a.id)).map((a) => ({ id: a.id, label: `${a.name} (${a.email})` }));
  if (person.userId !== null && !options.some((o) => o.id === person.userId)) options.unshift({ id: person.userId, label: `${person.userName ?? person.name} (not in the active accounts)` });
  return options;
}

// Settings > Users: the "Done by" list on a pull request. Each entry is an account or free text; free text can be linked to an account later.
export default function ExecutorUsersSettings({ people, accounts }: { people: Person[]; accounts: Account[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [name, setName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  useUnsaved(name.trim() !== "" || accountId !== "" || (editing !== null && editing.name !== people.find((p) => p.id === editing.id)?.name));

  async function call(url: string, method: string, body?: object, ok = "Saved.") {
    setBusy(true);
    setNotice(null);
    const r = await requestJson(url, { method, body, fallback: "Could not save." });
    setNotice({ ok: r.ok, text: r.ok ? ok : r.message });
    if (r.ok) router.refresh();
    setBusy(false);
    return r.ok;
  }

  const taken = new Set(people.map((p) => p.userId));
  const free = accounts.filter((a) => !taken.has(a.id));

  return (
    <div className="space-y-4">
      <SettingsSectionCard title="Pull request executors">
        <p className="text-sm text-slate-600">People offered in the “Done by” list on a pull request. Add an account, or type a name and link it to an account later.</p>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <form
            className="flex items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await call("/api/prism/executors", "POST", { name }, "Added.")) setName("");
            }}
          >
            <label className="block flex-1 text-sm text-slate-700">
              <span className="block text-slate-500">Add a name (free text)</span>
              <input className={SETTINGS_INPUT_CLASS} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Qyaqya" />
            </label>
            <button type="submit" className={SETTINGS_BUTTON_CLASS} disabled={busy || !name.trim()}>Add</button>
          </form>
          <form
            className="flex items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await call("/api/prism/executors", "POST", { userId: Number(accountId) }, "Added.")) setAccountId("");
            }}
          >
            <label className="block flex-1 text-sm text-slate-700">
              <span className="block text-slate-500">Add an account</span>
              <select className={SETTINGS_INPUT_CLASS} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">Choose an account…</option>
                {free.map((a) => (
                  <option key={a.id} value={a.id}>{a.name} ({a.email})</option>
                ))}
              </select>
            </label>
            <button type="submit" className={SETTINGS_BUTTON_CLASS} disabled={busy || !accountId}>Add</button>
          </form>
        </div>

        <p role="status" aria-live="polite" className={`mt-3 min-h-5 text-sm ${notice ? (notice.ok ? "text-emerald-700" : "text-red-700") : ""}`}>{notice?.text ?? ""}</p>

        {people.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Nobody on the list yet.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Executors</caption>
              <thead className="text-left text-slate-500">
                <tr>
                  <th scope="col" className="py-1 pr-4 font-medium">Name</th>
                  <th scope="col" className="py-1 pr-4 font-medium">Linked account</th>
                  <th scope="col" className="py-1 pr-4 font-medium">Pull requests</th>
                  <th scope="col" className="py-1 font-medium"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => {
                  const options = accountOptions(p, accounts, taken);
                  return (
                    <tr key={p.id} className="border-t border-slate-100 align-middle">
                      <td className="py-2 pr-4">
                        {p.userName ? (
                          <span className="font-medium">{p.userName}</span>
                        ) : editing?.id === p.id ? (
                          <input aria-label={`Name for ${p.name}`} className={SETTINGS_INPUT_CLASS} value={editing.name} maxLength={120} autoFocus onChange={(e) => setEditing({ id: p.id, name: e.target.value })} />
                        ) : (
                          <span className="font-medium">{p.name}</span>
                        )}
                        {!p.userName && <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">free text</span>}
                      </td>
                      <td className="py-2 pr-4">
                        <select aria-label={`Linked account for ${p.userName ?? p.name}`} className={SETTINGS_INPUT_CLASS} disabled={busy} value={p.userId ?? ""} onChange={(e) => void call(`/api/prism/executors/${p.id}`, "PATCH", { userId: e.target.value === "" ? null : Number(e.target.value) }, e.target.value === "" ? "Unlinked." : "Linked.")}>
                          <option value="">Not linked</option>
                          {options.map((a) => (
                            <option key={a.id} value={a.id}>{a.label}</option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2 pr-4 text-slate-600">{p.inUse}</td>
                      <td className="py-2 text-right whitespace-nowrap">
                        {!p.userName && editing?.id === p.id ? (
                          <>
                            <button type="button" className={SETTINGS_BUTTON_CLASS} disabled={busy || !editing.name.trim()} onClick={async () => { if (await call(`/api/prism/executors/${p.id}`, "PATCH", { name: editing.name })) setEditing(null); }}>Save</button>{" "}
                            <button type="button" className={SETTINGS_BUTTON_CLASS} onClick={() => setEditing(null)}>Cancel</button>
                          </>
                        ) : (
                          <>
                            {!p.userName && <button type="button" className={SETTINGS_BUTTON_CLASS} onClick={() => setEditing({ id: p.id, name: p.name })}>Rename</button>}{" "}
                            <button type="button" className={SETTINGS_BUTTON_CLASS} disabled={busy || p.inUse > 0} title={p.inUse > 0 ? "Reassign its pull requests first" : undefined} onClick={() => { if (window.confirm(`Remove ${p.userName ?? p.name} from the list?`)) void call(`/api/prism/executors/${p.id}`, "DELETE", undefined, "Removed."); }}>Remove</button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SettingsSectionCard>
    </div>
  );
}
