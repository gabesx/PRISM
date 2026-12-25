"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { HealthSnapshot } from "@/lib/prism/installations";
import type { RepositoryListItem } from "@/lib/prism/repositories";
import { requestJson } from "./api";
import ConnectionCard from "./settings/ConnectionCard";
import RepositoriesCard from "./settings/RepositoriesCard";
import SetupChecklist from "./settings/SetupChecklist";
import SyncCard from "./settings/SyncCard";
import { useAction } from "./settings/useAction";

/** A backfill advances one bounded step per pass: "Sync now" keeps going until every repository is complete, or gives up after this many. */
const MAX_SYNC_PASSES = 10;

// Settings > Integration: the setup checklist, the credentials form (`children`), then the connection, sync and repositories. Everything here talks to /api/prism/*; the browser never sees a GitHub credential, and
// repositories and people are always named by internal id. The three cards share one status line and one busy state, so two changes cannot overlap.
export default function PrismSettings({ initialHealth, children }: { initialHealth: HealthSnapshot; children?: ReactNode }) {
  const [health, setHealth] = useState(initialHealth);
  const [given, setGiven] = useState(initialHealth);
  if (given !== initialHealth) { // the page was read again, because the credentials form saved something
    setGiven(initialHealth);
    setHealth(initialHealth);
  }
  const [repos, setRepos] = useState<RepositoryListItem[]>([]);

  const load = useCallback(
    () => Promise.all([requestJson<{ health: HealthSnapshot }>("/api/prism/health"), requestJson<{ repositories: RepositoryListItem[] }>("/api/prism/repositories")]),
    []
  );
  const apply = useCallback(([h, r]: Awaited<ReturnType<typeof load>>) => {
    if (h.ok) setHealth(h.data.health);
    if (r.ok) setRepos(r.data.repositories);
  }, []);
  const { busy, notice, version, run, act } = useAction(useCallback(async () => apply(await load()), [apply, load]));

  useEffect(() => {
    let live = true;
    void load().then((d) => {
      if (live) apply(d);
    });
    return () => {
      live = false;
    };
  }, [apply, load]);

  const syncNow = () =>
    run(async () => {
      for (let i = 0; i < MAX_SYNC_PASSES; i++) {
        const r = await requestJson<{ health: HealthSnapshot }>("/api/prism/sync", { method: "POST", fallback: "Sync failed." });
        if (!r.ok) return r.message;
        setHealth(r.data.health);
        if (r.data.health.sync.repositories.every((x) => x.backfillComplete)) break;
      }
      return "Sync finished.";
    }, "Syncing pull requests...");

  return (
    <div className="space-y-6">
      <SetupChecklist health={health} />
      {children}
      <div>
        <h2 className="text-xl font-semibold text-slate-900">PRISM Integration</h2>
        <p className="mt-1 text-sm text-slate-500">GitHub App connection, repositories and synchronisation. PRISM only reads: it cannot write to GitHub.</p>
      </div>
      <div role="status" aria-live="polite" className="min-h-5 text-sm text-slate-700">
        {notice}
      </div>
      <ConnectionCard health={health} busy={busy} act={act} />
      <SyncCard health={health} busy={busy} act={act} run={run} version={version} onSyncNow={() => void syncNow()} />
      <RepositoriesCard repos={repos} busy={busy} act={act} />
    </div>
  );
}
