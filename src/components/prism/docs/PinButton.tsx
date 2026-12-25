"use client";

import { Pin } from "lucide-react";
import { useState } from "react";

/** Pins the open document to this person's own list (GitHub Docs start page and the quick switcher). */
export default function PinButton({ repositoryId, path, docRef, pinned: initial }: { repositoryId: string; path: string; docRef: string | null; pinned: boolean }) {
  const [pinned, setPinned] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function toggle() {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/prism/docs/recent", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ repositoryId, path, ref: docRef, pinned: !pinned }) });
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      if (res.ok) setPinned(!pinned);
      else setMessage(body.message ?? "Could not change the pin.");
    } catch {
      setMessage("Could not change the pin.");
    }
    setBusy(false);
  }

  return (
    <span className="inline-flex items-center gap-2">
      <span role="status" className="text-[0.6875rem] text-red-700">{message}</span>
      <button type="button" onClick={() => void toggle()} disabled={busy} aria-pressed={pinned} aria-label="Pin document" title={pinned ? "Unpin document" : "Pin document"} className={`inline-flex items-center rounded-lg border p-1.5 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${pinned ? "border-indigo-200 bg-indigo-50 text-indigo-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
        <Pin size={16} aria-hidden="true" className={pinned ? "fill-current" : ""} />
      </button>
    </span>
  );
}
