"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ActivityArea, ActivityItem, ActivityPage } from "@/lib/prism/activity";
import { requestJson } from "../api";
import { SETTINGS_BUTTON_CLASS, SETTINGS_CARD_CLASS, SETTINGS_INLINE_INPUT_CLASS } from "../SettingsUi";
import { when } from "./when";

const AREAS: [ActivityArea | "", string][] = [["", "Everything"], ["settings", "Settings"], ["repositories", "Repositories"], ["executors", "Executors"], ["comments", "Comments"]];

function read(area: string, beforeId?: number) {
  const q = new URLSearchParams({ ...(area ? { area } : {}), ...(beforeId ? { beforeId: String(beforeId) } : {}) }).toString();
  return requestJson<ActivityPage>(`/api/prism/activity${q ? `?${q}` : ""}`, { fallback: "The activity log could not be read." });
}

export function ActivityList({ items }: { items: ActivityItem[] }) {
  return (
    <ul aria-label="Activity" className="mt-4 divide-y divide-slate-100">
      {items.map((i) => (
        <li key={i.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-sm text-slate-700">
          <span className="min-w-0 break-words">
            <span className="font-semibold text-slate-900">{i.actor ?? "PRISM"}</span>{i.actor ? " " : ": "}{i.what}
            {i.subject && <> {i.href ? <Link prefetch={false} href={i.href} className="rounded text-indigo-700 underline hover:text-indigo-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">{i.subject}</Link> : <span className="font-medium">{i.subject}</span>}</>}
          </span>
          <time dateTime={i.at} className="text-xs text-slate-500">{when(i.at)}</time>
        </li>
      ))}
    </ul>
  );
}

/** Who changed what. Read when the tab is open, and again each time it is opened. */
export default function ActivityLog({ active }: { active: boolean }) {
  const [area, setArea] = useState<ActivityArea | "">("");
  const [data, setData] = useState<{ area: string; page: ActivityPage } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void read(area).then((r) => {
      if (!live) return;
      setError(r.ok ? null : r.message);
      if (r.ok) setData({ area, page: r.data });
    });
    return () => {
      live = false;
    };
  }, [active, area]);

  async function older(beforeId: number) {
    setBusy(true);
    const r = await read(area, beforeId);
    setError(r.ok ? null : r.message);
    // Dropped when the area was changed meanwhile: these rows belong to the other list.
    if (r.ok) setData((d) => (d?.area === area ? { area, page: { items: [...d.page.items, ...r.data.items.filter((x) => !d.page.items.some((y) => y.id === x.id))], nextBeforeId: r.data.nextBeforeId } } : d));
    setBusy(false);
  }

  const page = data?.area === area ? data.page : null;
  const next = page?.nextBeforeId ?? null;
  return (
    <section aria-labelledby="activity-heading" className={SETTINGS_CARD_CLASS}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="activity-heading" className="font-semibold text-slate-900">Activity log</h2>
          <p className="mt-1 text-sm text-slate-600">Everyone who can use PRISM can see this. Comment text and setting values are not shown.</p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Show
          <select value={area} onChange={(e) => { setArea(e.target.value as ActivityArea | ""); setError(null); }} className={SETTINGS_INLINE_INPUT_CLASS}>
            {AREAS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </label>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      {page === null ? !error && <p className="mt-4 text-sm text-slate-500">Loading…</p> : page.items.length === 0 ? <p className="mt-4 text-sm text-slate-500">Nothing has been recorded here yet.</p> : <ActivityList items={page.items} />}
      {next !== null && <button type="button" className={`mt-3 ${SETTINGS_BUTTON_CLASS}`} aria-disabled={busy} onClick={() => { if (!busy) void older(next); }}>Show older activity</button>}
    </section>
  );
}
