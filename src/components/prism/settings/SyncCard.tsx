"use client";

import type { HealthSnapshot } from "@/lib/prism/installations";
import { requestJson } from "../api";
import { SETTINGS_BUTTON_CLASS, SETTINGS_CARD_CLASS } from "../SettingsUi";
import SyncRuns from "./SyncRuns";
import type { Act, Run } from "./useAction";
import { when } from "./when";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** What a retry put back in line. It says nothing about success: the work itself happens in the background. */
export function retryNotice(r: { pullRequests: number; deliveries: number }): string {
  if (r.pullRequests + r.deliveries === 0) return "Nothing had to be put back in the queue.";
  const parts = [r.pullRequests > 0 && plural(r.pullRequests, "pull request", "pull requests"), r.deliveries > 0 && plural(r.deliveries, "webhook delivery", "webhook deliveries")].filter(Boolean);
  return `Put back in the queue: ${parts.join(" and ")}. They are tried again in the background.`;
}

/** Pull request synchronisation: the switch, the state of every repository, the queue, what was given up on and the recent runs. */
export default function SyncCard({ health, busy, act, run, version, onSyncNow }: { health: HealthSnapshot; busy: boolean; act: Act; run: Run; version: number; onSyncNow: () => void }) {
  const canRetry = !busy && health.enabled && health.sync.enabled;
  const retry = (repositoryId?: number) =>
    void run(async () => {
      const r = await requestJson<{ pullRequests: number; deliveries: number }>("/api/prism/sync/retry", { method: "POST", body: repositoryId ? { repositoryId } : {}, fallback: "The retry did not start." });
      return r.ok ? retryNotice(r.data) : r.message;
    });
  return (
    <section className={SETTINGS_CARD_CLASS} aria-labelledby="prism-sync">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="prism-sync" className="text-sm font-semibold text-slate-800">
          Pull request sync
        </h2>
        <label className="ml-auto flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={health.sync.enabled}
            disabled={busy || !health.enabled || !health.installations.some((i) => i.permissionSet === "B")}
            onChange={(e) => void act(() => requestJson("/api/prism/config", { method: "PUT", body: { syncEnabled: e.target.checked } }), e.target.checked ? "Pull request sync is on." : "Pull request sync is off.")}
          />
          Sync pull requests from GitHub (read-only)
        </label>
        <button type="button" className={SETTINGS_BUTTON_CLASS} disabled={busy || !health.enabled || !health.sync.enabled} onClick={onSyncNow}>
          Sync now
        </button>
      </div>
      {!health.installations.some((i) => i.permissionSet === "B") && (
        <p className="mt-2 text-sm text-slate-500">Sync needs the installation to hold the read permissions Pull requests, Checks and Commit statuses. Until an organisation owner approves them in GitHub, it stays off.</p>
      )}
      {health.sync.repositories.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Pull request sync per repository</caption>
            <thead className="text-left text-slate-500">
              <tr>
                <th scope="col" className="py-1 pr-4 font-medium">Repository</th>
                <th scope="col" className="py-1 pr-4 font-medium">State</th>
                <th scope="col" className="py-1 pr-4 font-medium">Backfill</th>
                <th scope="col" className="py-1 pr-4 font-medium">Pull requests (open / all)</th>
                <th scope="col" className="py-1 pr-4 font-medium">Last success</th>
                <th scope="col" className="py-1 pr-4 font-medium">Problem</th>
                <th scope="col" className="py-1 font-medium">Gave up</th>
              </tr>
            </thead>
            <tbody>
              {health.sync.repositories.map((r) => (
                <tr key={r.repositoryId} className="border-t border-slate-100">
                  <td className="py-1.5 pr-4">{r.fullName}</td>
                  <td className="py-1.5 pr-4">{r.pausedUntil ? `paused until ${when(r.pausedUntil)}` : r.status}</td>
                  <td className="py-1.5 pr-4">{r.backfillComplete ? "complete" : "in progress"}</td>
                  <td className="py-1.5 pr-4">
                    {r.openPullRequests} / {r.pullRequests}
                  </td>
                  <td className="py-1.5 pr-4">{when(r.lastSuccessAt)}</td>
                  <td className="py-1.5 pr-4">{r.lastErrorCode ?? "-"}</td>
                  <td className="py-1.5 whitespace-nowrap">
                    {r.deadLetters}
                    {(r.deadLetters > 0 || (r.status === "error" && !r.backfillComplete)) && <button type="button" className={`ml-3 ${SETTINGS_BUTTON_CLASS}`} disabled={!canRetry} onClick={() => retry(r.repositoryId)} aria-label={`Retry ${r.fullName}`}>Retry</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-sm text-slate-500">
        Queue: {health.sync.queue.pending} waiting, {health.sync.queue.inFlight} being refreshed, {health.sync.queue.dead} gave up
        {health.sync.queue.oldestPendingSeconds !== null ? `; oldest waiting ${Math.ceil(health.sync.queue.oldestPendingSeconds / 60)} min` : ""}.
      </p>
      {(health.sync.queue.dead > 0 || health.inbox.failed > 0) && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="min-w-0 flex-1">
            Given up after repeated failures: {plural(health.sync.queue.dead, "pull request refresh", "pull request refreshes")} and {plural(health.inbox.failed, "webhook delivery", "webhook deliveries")}.
          </p>
          <button type="button" className={SETTINGS_BUTTON_CLASS} disabled={!canRetry} onClick={() => retry()}>Retry all</button>
        </div>
      )}
      {health.enabled && <SyncRuns version={version} />}
    </section>
  );
}
