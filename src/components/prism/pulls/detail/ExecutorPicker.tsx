"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Person = { id: number; name: string };

// Sets who actually did the work on this pull request. A dashboard-only mapping: nothing is sent to GitHub. People are chosen by their Performance
// account name, from those who hold an active grant on this repository.
export default function ExecutorPicker({ pullRequestId, authorLogin, current, candidates }: { pullRequestId: number; authorLogin: string | null; current: Person | null; candidates: Person[] }) {
  const router = useRouter();
  const [value, setValue] = useState<string>(current ? String(current.id) : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = value !== (current ? String(current.id) : "");

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/prism/pull-requests/${pullRequestId}/executor`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: value === "" ? null : Number(value) }) });
      if (res.ok) {
        setMessage({ ok: true, text: "Saved." });
        router.refresh();
      } else {
        const b = (await res.json().catch(() => ({}))) as { message?: string };
        setMessage({ ok: false, text: b.message ?? "Could not save." });
      }
    } catch {
      setMessage({ ok: false, text: "Could not save. Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <p>
        {current ? <span className="font-medium">{current.name}</span> : <span className="text-slate-500">{authorLogin ?? "Not set"} (the author)</span>}
      </p>
      <label className="block text-xs text-slate-600">
        <span className="block">Done by</span>
        <select value={value} onChange={(e) => setValue(e.target.value)} disabled={busy} className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
          <option value="">Not set (the author)</option>
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <button type="button" onClick={save} disabled={busy || !dirty} className="rounded-lg border border-slate-300 bg-white px-3 py-1 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        {busy ? "Saving…" : "Save"}
      </button>
      <p role="status" className={`text-xs ${message ? (message.ok ? "text-emerald-700" : "text-red-700") : "sr-only"}`}>
        {message?.text ?? ""}
      </p>
      <p className="text-xs text-slate-500">Only in this dashboard: nothing is changed on GitHub.</p>
    </div>
  );
}
