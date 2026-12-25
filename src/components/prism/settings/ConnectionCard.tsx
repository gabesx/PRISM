"use client";

import { useState } from "react";
import type { HealthSnapshot } from "@/lib/prism/installations";
import { requestJson } from "../api";
import { SETTINGS_BUTTON_CLASS, SETTINGS_CARD_CLASS, SETTINGS_INLINE_INPUT_CLASS } from "../SettingsUi";
import { useUnsaved } from "./unsaved";
import type { Act } from "./useAction";
import { when } from "./when";

const STATE_STYLE: Record<string, string> = {
  ok: "bg-emerald-100 text-emerald-800",
  degraded: "bg-amber-100 text-amber-800",
  error: "bg-red-100 text-red-800",
  not_configured: "bg-slate-200 text-slate-700",
};
const STATE_LABEL: Record<string, string> = { ok: "Healthy", degraded: "Degraded", error: "Needs attention", not_configured: "Not configured" };

/** The GitHub App connection: the switch, the verdict and its reasons, the trusted account and its installations. */
export default function ConnectionCard({ health, busy, act }: { health: HealthSnapshot; busy: boolean; act: Act }) {
  const [account, setAccount] = useState(health.accountLogin);
  useUnsaved(account.trim().toLowerCase() !== health.accountLogin.toLowerCase());
  return (
    <section className={SETTINGS_CARD_CLASS} aria-labelledby="prism-conn">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="prism-conn" className="text-sm font-semibold text-slate-800">
          Connection
        </h2>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATE_STYLE[health.state]}`}>{STATE_LABEL[health.state]}</span>
        <label className="ml-auto flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={health.enabled} disabled={busy} onChange={(e) => void act(() => requestJson("/api/prism/config", { method: "PUT", body: { enabled: e.target.checked } }), e.target.checked ? "PRISM is on." : "PRISM is off.")} />
          PRISM enabled
        </label>
        <button type="button" className={SETTINGS_BUTTON_CLASS} disabled={busy || !health.enabled} onClick={() => void act(() => requestJson("/api/prism/health", { method: "POST" }), "Checked with GitHub.")}>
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
          <dd>{health.config.appId && health.config.privateKey ? "set" : "missing"}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Webhook secret</dt>
          <dd>{health.config.webhookSecret ? "set" : "missing"}</dd>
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
          void act(() => requestJson("/api/prism/config", { method: "PUT", body: { accountLogin: account } }), "Trusted account saved.");
        }}
      >
        <label className="text-sm text-slate-700">
          <span className="block text-slate-500">GitHub account whose installation to trust</span>
          <input className={SETTINGS_INLINE_INPUT_CLASS} value={account} onChange={(e) => setAccount(e.target.value)} placeholder="organisation or user name" maxLength={39} />
        </label>
        <button type="submit" className={SETTINGS_BUTTON_CLASS} disabled={busy}>
          Save
        </button>
      </form>
      {health.installations.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Installations</caption>
            <thead className="text-left text-slate-500">
              <tr>
                <th scope="col" className="py-1 pr-4 font-medium">Account</th>
                <th scope="col" className="py-1 pr-4 font-medium">Status</th>
                <th scope="col" className="py-1 pr-4 font-medium">Permissions</th>
                <th scope="col" className="py-1 pr-4 font-medium">Last OK</th>
                <th scope="col" className="py-1 font-medium">Last error</th>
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
  );
}
