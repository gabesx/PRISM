"use client";

import { useCallback, useEffect, useState } from "react";
import type { HealthSnapshot } from "@/lib/prism/installations";
import type { RepositoryListItem } from "@/lib/prism/repositories";
import type { CapabilityUser, GrantListItem } from "@/lib/prism/grants";

// Settings > PRISM Integration (Phase A, read-only). Everything here talks to /api/prism/*; the browser never sees a GitHub credential, and
// repositories and people are always named by internal id.

type Api<T> = { success: boolean; message?: string } & T;

async function call<T>(url: string, init?: RequestInit): Promise<Api<T>> {
  try {
    const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
    return (await res.json()) as Api<T>;
  } catch {
    return { success: false, message: "The request failed." } as Api<T>;
  }
}

const STATE_STYLE: Record<string, string> = {
  ok: "bg-emerald-100 text-emerald-800",
  degraded: "bg-amber-100 text-amber-800",
  error: "bg-red-100 text-red-800",
  not_configured: "bg-slate-200 text-slate-700",
};
const STATE_LABEL: Record<string, string> = { ok: "Healthy", degraded: "Degraded", error: "Needs attention", not_configured: "Not configured" };

const card = "bg-white rounded-xl shadow-sm p-5";
const btn = "rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";
const input = "rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

export default function PrismSettings({ initialHealth }: { initialHealth: HealthSnapshot }) {
  const [health, setHealth] = useState(initialHealth);
  const [repos, setRepos] = useState<RepositoryListItem[]>([]);
  const [grants, setGrants] = useState<GrantListItem[]>([]);
  const [users, setUsers] = useState<CapabilityUser[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [account, setAccount] = useState(initialHealth.accountLogin);
  const [grantUser, setGrantUser] = useState("");
  const [grantRepo, setGrantRepo] = useState("");
  const [grantLevel, setGrantLevel] = useState<"viewer" | "commenter">("viewer");

  const load = useCallback(async () => {
    const [h, r, g, u] = await Promise.all([
      call<{ health: HealthSnapshot }>("/api/prism/health"),
      call<{ repositories: RepositoryListItem[] }>("/api/prism/repositories"),
      call<{ grants: GrantListItem[] }>("/api/prism/grants"),
      call<{ users: CapabilityUser[] }>("/api/prism/capabilities"),
    ]);
    return { h, r, g, u };
  }, []);

  const apply = useCallback((d: Awaited<ReturnType<typeof load>>) => {
    if (d.h.success) setHealth(d.h.health);
    if (d.r.success) setRepos(d.r.repositories);
    if (d.g.success) setGrants(d.g.grants);
    if (d.u.success) setUsers(d.u.users);
  }, []);

  const refresh = useCallback(async () => apply(await load()), [apply, load]);

  useEffect(() => {
    let live = true;
    void load().then((d) => {
      if (live) apply(d);
    });
    return () => {
      live = false;
    };
  }, [apply, load]);

  async function act(run: () => Promise<Api<object>>, ok: string) {
    setBusy(true);
    setNotice(null);
    const r = await run();
    setNotice(r.success ? ok : r.message ?? "That did not work.");
    await refresh();
    setBusy(false);
  }

  const onboarded = repos.filter((r) => r.status === "onboarded");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">PRISM Integration</h1>
        <p className="text-sm text-slate-500 mt-1">GitHub App connection, repositories and who may open them. Phase A is read-only: PRISM cannot write to GitHub.</p>
      </div>

      <div role="status" aria-live="polite" className="min-h-5 text-sm text-slate-700">
        {notice}
      </div>

      <section className={card} aria-labelledby="prism-conn">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="prism-conn" className="text-sm font-semibold text-slate-800">
            Connection
          </h2>
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATE_STYLE[health.state]}`}>{STATE_LABEL[health.state]}</span>
          <label className="ml-auto flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={health.enabled} disabled={busy} onChange={(e) => void act(() => call("/api/prism/config", { method: "PUT", body: JSON.stringify({ enabled: e.target.checked }) }), e.target.checked ? "PRISM is on." : "PRISM is off.")} />
            PRISM enabled
          </label>
          <button type="button" className={btn} disabled={busy || !health.enabled} onClick={() => void act(() => call("/api/prism/health", { method: "POST" }), "Checked with GitHub.")}>
            Check now
          </button>
        </div>
        {health.reasons.length > 0 && (
          <ul className="mt-3 list-disc pl-5 text-sm text-slate-600">
            {health.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
        <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-slate-500">App id and private key</dt>
            <dd>{health.config.appId && health.config.privateKey ? "set in the environment" : "missing"}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Webhook secret</dt>
            <dd>{health.config.webhookSecret ? "set in the environment" : "missing"}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Webhook inbox</dt>
            <dd>
              {health.inbox.received + health.inbox.processing} pending, {health.inbox.failed} failed; last received {when(health.inbox.lastReceivedAt)}
            </dd>
          </div>
        </dl>
        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => call("/api/prism/config", { method: "PUT", body: JSON.stringify({ accountLogin: account }) }), "Trusted account saved.");
          }}
        >
          <label className="text-sm text-slate-700">
            <span className="block text-slate-500">GitHub account whose installation to trust</span>
            <input className={input} value={account} onChange={(e) => setAccount(e.target.value)} placeholder="organisation or user name" maxLength={39} />
          </label>
          <button type="submit" className={btn} disabled={busy}>
            Save
          </button>
        </form>
        {health.installations.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Installations</caption>
              <thead className="text-left text-slate-500">
                <tr>
                  <th className="py-1 pr-4 font-medium">Account</th>
                  <th className="py-1 pr-4 font-medium">Status</th>
                  <th className="py-1 pr-4 font-medium">Permissions</th>
                  <th className="py-1 pr-4 font-medium">Last OK</th>
                  <th className="py-1 font-medium">Last error</th>
                </tr>
              </thead>
              <tbody>
                {health.installations.map((i) => (
                  <tr key={i.id} className="border-t border-slate-100">
                    <td className="py-1.5 pr-4">{i.accountLogin}</td>
                    <td className="py-1.5 pr-4">{i.status}</td>
                    <td className="py-1.5 pr-4">{Object.entries(i.permissions).map(([k, v]) => `${k}:${v}`).join(", ") || "-"}{i.permissionDrift.length > 0 && <span className="ml-2 text-red-700">unexpected: {i.permissionDrift.join(", ")}</span>}</td>
                    <td className="py-1.5 pr-4">{when(i.lastOkAt)}</td>
                    <td className="py-1.5">{i.lastErrorCode ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={card} aria-labelledby="prism-sync">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="prism-sync" className="text-sm font-semibold text-slate-800">
            Pull request sync
          </h2>
          <label className="ml-auto flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={health.sync.enabled}
              disabled={busy || !health.enabled || !health.installations.some((i) => i.permissionSet === "B")}
              onChange={(e) => void act(() => call("/api/prism/config", { method: "PUT", body: JSON.stringify({ syncEnabled: e.target.checked }) }), e.target.checked ? "Pull request sync is on." : "Pull request sync is off.")}
            />
            Sync pull requests from GitHub (read-only)
          </label>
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
                  <th className="py-1 pr-4 font-medium">Repository</th>
                  <th className="py-1 pr-4 font-medium">State</th>
                  <th className="py-1 pr-4 font-medium">Backfill</th>
                  <th className="py-1 pr-4 font-medium">Pull requests (open / all)</th>
                  <th className="py-1 pr-4 font-medium">Last success</th>
                  <th className="py-1 font-medium">Problem</th>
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
                    <td className="py-1.5">{r.lastErrorCode ?? "-"}</td>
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
      </section>

      <section className={card} aria-labelledby="prism-repos">
        <h2 id="prism-repos" className="text-sm font-semibold text-slate-800">
          Repositories
        </h2>
        <p className="text-sm text-slate-500 mt-1">Discovered repositories grant nothing. Onboard the ones PRISM may use, then grant people access to them.</p>
        {repos.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No repositories discovered yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Repositories</caption>
              <thead className="text-left text-slate-500">
                <tr>
                  <th className="py-1 pr-4 font-medium">Repository</th>
                  <th className="py-1 pr-4 font-medium">Status</th>
                  <th className="py-1 pr-4 font-medium">Grants</th>
                  <th className="py-1 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {repos.map((r) => (
                  <tr key={r.id} className="border-t border-slate-100">
                    <td className="py-1.5 pr-4">
                      {r.fullName} {r.isPrivate ? "" : "(public)"} {r.isArchived ? "(archived)" : ""}
                    </td>
                    <td className="py-1.5 pr-4">{r.status}</td>
                    <td className="py-1.5 pr-4">{r.grantCount}</td>
                    <td className="py-1.5 text-right">
                      {(r.status === "discovered" || r.status === "disabled") && (
                        <button type="button" className={btn} disabled={busy} onClick={() => void act(() => call(`/api/prism/repositories/${r.id}`, { method: "PATCH", body: JSON.stringify({ status: "onboarded" }) }), `${r.fullName} onboarded.`)}>
                          Onboard
                        </button>
                      )}
                      {r.status === "onboarded" && (
                        <button type="button" className={btn} disabled={busy} onClick={() => void act(() => call(`/api/prism/repositories/${r.id}`, { method: "PATCH", body: JSON.stringify({ status: "disabled" }) }), `${r.fullName} disabled.`)}>
                          Disable
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={card} aria-labelledby="prism-access">
        <h2 id="prism-access" className="text-sm font-semibold text-slate-800">
          Access
        </h2>
        <p className="text-sm text-slate-500 mt-1">
          A person needs the PRISM capability <em>and</em> a grant on a repository. Administering PRISM does not give access to any repository. Commenting arrives in a later phase; the commenter level is stored but does nothing yet.
        </p>

        <h3 className="mt-4 text-sm font-medium text-slate-700">Capabilities</h3>
        <div className="mt-2 overflow-x-auto max-h-64">
          <table className="w-full text-sm">
            <caption className="sr-only">PRISM capabilities per person</caption>
            <thead className="text-left text-slate-500">
              <tr>
                <th className="py-1 pr-4 font-medium">Person</th>
                <th className="py-1 pr-4 font-medium">Open PRISM</th>
                <th className="py-1 font-medium">Comment (later)</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-t border-slate-100">
                  <td className="py-1.5 pr-4">
                    {u.name} <span className="text-slate-400">{u.email}</span>
                  </td>
                  {(["prism_access", "prism_comment"] as const).map((cap) => (
                    <td key={cap} className="py-1.5 pr-4">
                      <input
                        type="checkbox"
                        aria-label={`${cap === "prism_access" ? "Open PRISM" : "Comment"} for ${u.name}`}
                        checked={u.capabilities[cap]}
                        disabled={busy}
                        onChange={(e) => void act(() => call("/api/prism/capabilities", { method: "PUT", body: JSON.stringify({ userId: u.id, capability: cap, enabled: e.target.checked }) }), "Capability saved.")}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h3 className="mt-5 text-sm font-medium text-slate-700">Repository grants</h3>
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => call("/api/prism/grants", { method: "POST", body: JSON.stringify({ userId: Number(grantUser), repositoryId: Number(grantRepo), level: grantLevel }) }), "Grant saved.");
          }}
        >
          <label className="text-sm text-slate-700">
            <span className="block text-slate-500">Person</span>
            <select className={input} value={grantUser} onChange={(e) => setGrantUser(e.target.value)} required>
              <option value="">Choose…</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm text-slate-700">
            <span className="block text-slate-500">Repository</span>
            <select className={input} value={grantRepo} onChange={(e) => setGrantRepo(e.target.value)} required>
              <option value="">Choose…</option>
              {onboarded.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.fullName}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm text-slate-700">
            <span className="block text-slate-500">Level</span>
            <select className={input} value={grantLevel} onChange={(e) => setGrantLevel(e.target.value as "viewer" | "commenter")}>
              <option value="viewer">viewer</option>
              <option value="commenter">commenter</option>
            </select>
          </label>
          <button type="submit" className={btn} disabled={busy || !grantUser || !grantRepo}>
            Grant
          </button>
        </form>
        {grants.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No grants yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Active repository grants</caption>
              <thead className="text-left text-slate-500">
                <tr>
                  <th className="py-1 pr-4 font-medium">Person</th>
                  <th className="py-1 pr-4 font-medium">Repository</th>
                  <th className="py-1 pr-4 font-medium">Level</th>
                  <th className="py-1 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {grants.map((g) => (
                  <tr key={g.id} className="border-t border-slate-100">
                    <td className="py-1.5 pr-4">
                      {g.userName}
                      {!g.hasAccessCapability && <span className="ml-2 text-amber-700">no PRISM capability yet</span>}
                    </td>
                    <td className="py-1.5 pr-4">{g.repositoryName}</td>
                    <td className="py-1.5 pr-4">{g.level}</td>
                    <td className="py-1.5 text-right">
                      <button type="button" className={btn} disabled={busy} onClick={() => void act(() => call(`/api/prism/grants?id=${g.id}`, { method: "DELETE" }), "Grant revoked.")}>
                        Revoke
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
