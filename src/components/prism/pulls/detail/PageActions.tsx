"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { requestJson } from "@/components/prism/api";

/** Tells PRISM which version of the pull request this person has now seen. Shows nothing; if it fails, the mark in the lists simply stays. */
export function SeenMarker({ pullRequestId, updatedAt }: { pullRequestId: number; updatedAt: string }) {
  const router = useRouter();
  useEffect(() => {
    void requestJson<{ cleared?: boolean }>(`/api/prism/pull-requests/${pullRequestId}/seen`, { method: "POST", body: { updatedAt }, keepalive: true }).then((r) => {
      if (r.ok && r.data.cleared) router.refresh(); // lists kept by the browser would still show the mark on Back
    });
  }, [pullRequestId, updatedAt, router]);
  return null;
}

const CHECKS_AFTER_MS = [3000, 8000, 20_000];

/** Asks for this pull request to be read again from GitHub, then reloads the page's data a few times while that happens in the background. */
export function RefreshButton({ pullRequestId, syncedAt }: { pullRequestId: number; syncedAt: string }) {
  const router = useRouter();
  const [asked, setAsked] = useState<string | null>(null); // the syncedAt that was shown when it was asked for
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  async function refresh() {
    setBusy(true);
    setError(null);
    const r = await requestJson(`/api/prism/pull-requests/${pullRequestId}/refresh`, { method: "POST", fallback: "Could not refresh." });
    setBusy(false);
    if (!r.ok) {
      setAsked(null);
      return setError(r.message);
    }
    setAsked(syncedAt);
    timers.current.forEach(clearTimeout);
    timers.current = CHECKS_AFTER_MS.map((ms) => setTimeout(() => router.refresh(), ms));
  }
  const message = error ?? (asked === null ? "" : asked === syncedAt ? "Asked GitHub. This page updates by itself." : "Up to date.");
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" onClick={refresh} disabled={busy} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        <RefreshCw size={13} aria-hidden="true" />
        Refresh from GitHub
      </button>
      <span role="status" className={error ? "text-xs text-red-700" : "text-xs text-slate-500"}>{message}</span>
    </span>
  );
}
