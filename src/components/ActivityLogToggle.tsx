"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import Toggle from "@/components/Toggle";

export default function ActivityLogToggle({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/settings/activity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) setError(data.message ?? "Failed to update the setting.");
      else router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-3">
      <Toggle checked={enabled} onChange={change} disabled={busy} title="Record page views and time on page" />
      <span className="text-sm text-slate-700">{enabled ? "Logging is on" : "Logging is off"}</span>
      {error && <span role="alert" className="text-sm text-red-700">{error}</span>}
    </div>
  );
}
