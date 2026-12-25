"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { requestJson } from "@/components/prism/api";
import type { ListView } from "@/lib/prism/pulls/list";
import type { SavedView } from "@/lib/prism/pulls/savedViews";

// A person's own saved views: open one, pin it to the sidebar, delete it, or save the search shown now. After every change the page is read again
// (router.refresh), which also brings the sidebar up to date.
const small = "rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";

export default function SavedViews({ view, q, tab, saved }: { view: ListView; q: string; tab: "open" | "closed"; saved: SavedView[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [pinned, setPinned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  async function run(path: string, method: string, body: object | undefined, done: string): Promise<boolean> {
    setBusy(true);
    setMessage(null);
    const r = await requestJson(`/api/prism/views${path}`, { method, body, fallback: "Could not save." });
    setBusy(false);
    setMessage(r.ok ? { text: done, error: false } : { text: r.message, error: true });
    if (r.ok) router.refresh();
    return r.ok;
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (await run("", "POST", { name, view, tab, query: q, pinned }, `Saved "${name.trim()}".`)) {
      setName("");
      setPinned(false);
    }
  }
  return (
    <details className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
      <summary className="cursor-pointer rounded font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">Saved views{saved.length > 0 ? ` (${saved.length})` : ""}</summary>
      <div className="mt-3 space-y-3">
        {saved.length === 0 ? (
          <p className="text-slate-500">None yet. Search for something, then save it here. Only you can see your saved views.</p>
        ) : (
          <ul aria-label="Your saved views" className="divide-y divide-slate-100">
            {saved.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 py-1.5">
                <Link href={s.href} className="min-w-0 flex-1 break-words rounded text-indigo-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">{s.name}</Link>
                <button type="button" disabled={busy} className={small} aria-label={s.pinned ? `Unpin ${s.name} from the sidebar` : `Pin ${s.name} to the sidebar`} onClick={() => void run(`/${s.id}`, "PATCH", { pinned: !s.pinned }, s.pinned ? "Removed from the sidebar." : "Pinned to the sidebar.")}>
                  {s.pinned ? "Unpin" : "Pin"}
                </button>
                <button type="button" disabled={busy} className={small} aria-label={`Delete ${s.name}`} onClick={() => { if (window.confirm(`Delete the saved view "${s.name}"?`)) void run(`/${s.id}`, "DELETE", undefined, "Deleted."); }}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={save} className="flex flex-wrap items-end gap-3 border-t border-slate-200 pt-3">
          <label className="flex flex-col gap-0.5 text-xs text-slate-500">
            <span>Name for the list shown now</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required className="w-60 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" />
          </label>
          <label className="flex items-center gap-1.5 py-1.5 text-sm">
            <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
            Pin to the sidebar
          </label>
          <button type="submit" disabled={busy || name.trim() === ""} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
            Save view
          </button>
        </form>
        <p role="status" className={message?.error ? "text-xs text-red-700" : "text-xs text-slate-500"}>{message?.text ?? ""}</p>
      </div>
    </details>
  );
}
