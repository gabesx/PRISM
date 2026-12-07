"use client";

import { useState } from "react";
import { SETTINGS_INPUT_CLASS, SettingsField, SettingsPageHeader, SettingsSectionCard, SettingsStatusBadge } from "@/components/settings/ui";
import type { TcmsSettingsView } from "@/lib/tcmsSettingsView";

const STATE_BADGE = {
  ready: { tone: "success", text: "Connection configured" },
  disabled: { tone: "neutral", text: "Not configured" },
  invalid: { tone: "warning", text: "Needs attention" },
} as const;

/** Settings -> Test Case Management Integration: where the TCMS API token and address are kept. The token is write-only. */
export default function TcmsSettingsForm({ initial }: { initial: TcmsSettingsView }) {
  const [view, setView] = useState(initial);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [timeout, setTimeoutValue] = useState(initial.timeoutMs === initial.range.defaultMs && initial.baseUrl === "" ? "" : String(initial.timeoutMs));
  const [token, setToken] = useState(""); // never filled from the server
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  async function send(body: Record<string, unknown>, done: string) {
    setBusy(true);
    setMessage(null);
    setErrors({});
    try {
      const res = await fetch("/api/settings/tcms", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setErrors(data.errors ?? {});
        setMessage({ ok: false, text: data.message ?? "Could not save." });
        return;
      }
      setView(data as TcmsSettingsView);
      setToken("");
      setMessage({ ok: true, text: data.changed?.length ? done : "Nothing changed." });
    } catch {
      setMessage({ ok: false, text: "Could not reach the server. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const save = () => send({ baseUrl, timeoutMs: timeout.trim() === "" ? "" : timeout.trim(), ...(token.trim() ? { token: token.trim() } : {}) }, "Saved.");
  const badge = STATE_BADGE[view.state];

  return (
    <div className="space-y-4">
      <SettingsPageHeader title="Test Case Management Integration">
        The connection Performance uses to read test cases, plans and runs from TCMS. The token is stored encrypted and is never shown again once saved.
      </SettingsPageHeader>

      <SettingsSectionCard title="TCMS connection" badge={<SettingsStatusBadge tone={badge.tone}>{badge.text}</SettingsStatusBadge>}>
        {!view.encryptionConfigured && (
          <p role="alert" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            SETTINGS_ENCRYPTION_KEY is not configured on the server, so a token cannot be saved securely yet.
          </p>
        )}
        {view.problems.length > 0 && (
          <ul className="mb-4 list-disc rounded-lg border border-amber-200 bg-amber-50 py-2 pl-7 pr-3 text-sm text-amber-800">
            {view.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <SettingsField label="TCMS address" htmlFor="tcms-base-url" hint="https only, for example https://te-portal.allofresh.com/tcms. Every request, with the token attached, goes only to this address.">
            <input id="tcms-base-url" type="url" inputMode="url" autoComplete="off" spellCheck={false} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://te-portal.allofresh.com/tcms" aria-invalid={!!errors.baseUrl} className={SETTINGS_INPUT_CLASS} />
            {errors.baseUrl && <p role="alert" className="mt-1.5 text-xs font-medium text-red-600">{errors.baseUrl}</p>}
          </SettingsField>

          <SettingsField
            label="API token"
            htmlFor="tcms-token"
            hint={view.tokenSaved ? `A token ending in ${view.tokenHint} is saved. Paste a new one to replace it; leave empty to keep it.` : "Paste the personal API token from your TCMS profile (tcms_ followed by 48 characters)."}
          >
            <input id="tcms-token" type="password" autoComplete="new-password" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} placeholder={view.tokenSaved ? "••••••••••••••••••••" : "tcms_…"} aria-invalid={!!errors.token} className={SETTINGS_INPUT_CLASS} />
            {errors.token && <p role="alert" className="mt-1.5 text-xs font-medium text-red-600">{errors.token}</p>}
          </SettingsField>

          <SettingsField label="Request timeout (ms)" htmlFor="tcms-timeout" hint={`Optional, ${view.range.minMs} to ${view.range.maxMs}. Empty uses ${view.range.defaultMs}.`}>
            <input id="tcms-timeout" type="number" inputMode="numeric" min={view.range.minMs} max={view.range.maxMs} step={1} value={timeout} onChange={(e) => setTimeoutValue(e.target.value)} placeholder={String(view.range.defaultMs)} aria-invalid={!!errors.timeoutMs} className={`${SETTINGS_INPUT_CLASS} max-w-[12rem]`} />
            {errors.timeoutMs && <p role="alert" className="mt-1.5 text-xs font-medium text-red-600">{errors.timeoutMs}</p>}
          </SettingsField>

          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={busy} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 disabled:opacity-60">
              {busy ? "Saving…" : "Save"}
            </button>
            {view.tokenSaved && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (window.confirm("Remove the saved TCMS token?")) void send({ clearToken: true }, "Token removed.");
                }}
                className="rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:opacity-60"
              >
                Remove token
              </button>
            )}
            {message && (
              <span role="status" className={`text-sm font-medium ${message.ok ? "text-emerald-700" : "text-red-600"}`}>
                {message.text}
              </span>
            )}
          </div>
        </form>
        <p className="mt-5 text-xs leading-relaxed text-slate-500">
          A value saved here is used instead of the server&rsquo;s TCMS_KEY, TCMS_API_BASE_URL and TCMS_API_TIMEOUT_MS settings; a field left empty falls back to them.
          A TCMS token carries its owner&rsquo;s permissions, so use the least-privileged account available.
        </p>
      </SettingsSectionCard>
    </div>
  );
}
