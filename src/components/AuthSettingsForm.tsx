"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import LoginForm from "@/components/login/LoginForm";
import type { PublicLoginConfig } from "@/lib/config/authConfig";
import type { ProviderState } from "@/lib/oidc/googleConfig";
import {
  NUMBER_FIELDS,
  changedValues,
  describeChanges,
  isDirty,
  validateValues,
  type AuthSettingsValues,
} from "@/lib/config/authSettingsForm";
import { useUnsavedChanges } from "@/lib/useUnsavedChanges";

export type AuthSettingsInitial = {
  values: AuthSettingsValues;
  provider: ProviderState;
  google: { operational: boolean; enableBlockers: string[] };
  overrides: { passwordLoginForced: boolean; ssoDisabled: boolean };
  preview: PublicLoginConfig;
  /** Result of a test sign-in that just ended (?google_test), from the URL. */
  testOutcome: { ok: boolean; reason: string | null } | null;
  /** Registration requests waiting for a decision (shown beside the Registration options). */
  pendingRegistrations?: number;
};

const INPUT =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 aria-[invalid=true]:border-red-400";
const BTN_GHOST =
  "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600";
const BTN_PRIMARY =
  "rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600";
const CARD = "bg-white rounded-xl shadow-sm px-6 py-5";

const STATE_BADGE: Record<string, { label: string; cls: string }> = {
  unconfigured: { label: "Not configured", cls: "bg-slate-100 text-slate-700" },
  configured: {
    label: "Configured · not verified",
    cls: "bg-amber-100 text-amber-800",
  },
  verified: { label: "Verified", cls: "bg-emerald-100 text-emerald-800" },
  stale: {
    label: "Verification out of date",
    cls: "bg-amber-100 text-amber-800",
  },
  failed: { label: "Last test failed", cls: "bg-red-100 text-red-800" },
};

const FAILURES: Record<string, string> = {
  flow_invalid:
    "The test sign-in expired or was opened in another browser. Run it again.",
  session_mismatch: "Your session changed during the test. Run it again.",
  config_changed: "The configuration changed during the test. Run it again.",
  provider_error: "Google reported an error or you cancelled.",
  token_exchange_failed:
    "Google refused the code. Check the client ID and secret.",
  id_token_invalid: "Google's answer could not be verified.",
  domain_not_allowed: "That Google account is outside the allowed domains.",
  hosted_domain_missing:
    "That Google account is not a Workspace account for an allowed domain.",
  email_unverified: "Google says that email address is not verified.",
  provider_unreachable: "Could not reach Google.",
  rate_limited: "Too many attempts. Try again in a few minutes.",
};

function Switch({
  id,
  checked,
  disabled,
  onChange,
  label,
}: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 ${checked ? "bg-emerald-600" : "bg-slate-300"}`}
    >
      <span
        className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : "translate-x-0.5"}`}
      />
    </button>
  );
}

function Confirm({
  title,
  lines,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  lines: string[];
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl"
      >
        <h2
          id="confirm-title"
          className="text-base font-semibold text-slate-900"
        >
          {title}
        </h2>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-slate-700">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            className={BTN_GHOST}
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className={BTN_PRIMARY}
            onClick={onConfirm}
            disabled={busy}
            autoFocus
          >
            {busy ? "Saving…" : "Confirm"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Row({
  title,
  hint,
  control,
  children,
}: {
  title: string;
  hint: ReactNode;
  control: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="py-4 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900">{title}</p>
          <div className="mt-0.5 text-sm text-slate-500">{hint}</div>
        </div>
        <div className="flex shrink-0 items-center gap-2">{control}</div>
      </div>
      {children}
    </div>
  );
}

export default function AuthSettingsForm({
  initial,
}: {
  initial: AuthSettingsInitial;
}) {
  const router = useRouter();
  const [saved, setSaved] = useState(initial.values);
  const [draft, setDraft] = useState(initial.values);
  const [provider, setProvider] = useState(initial.provider);
  const [google, setGoogle] = useState(initial.google);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState<null | "settings" | "provider">(
    null,
  );
  const [status, setStatus] = useState<{
    ok: boolean;
    text: string;
    errors?: string[];
  } | null>(
    initial.testOutcome
      ? {
          ok: initial.testOutcome.ok,
          text: initial.testOutcome.ok
            ? "Test sign-in succeeded: the provider is verified."
            : `Test sign-in failed. ${(initial.testOutcome.reason && FAILURES[initial.testOutcome.reason]) || "Check the configuration and run it again."}`,
        }
      : null,
  );

  // Provider panel
  const [panelOpen, setPanelOpen] = useState(
    initial.provider.state === "unconfigured",
  );
  const [clientId, setClientId] = useState(initial.provider.clientId);
  const [secret, setSecret] = useState("");
  const [domains, setDomains] = useState(initial.provider.allowedDomains);
  const [domainInput, setDomainInput] = useState("");
  const [emails, setEmails] = useState(initial.provider.allowedEmails);
  const [emailInput, setEmailInput] = useState("");
  const [testing, setTesting] = useState(false);

  const dirty = isDirty(draft, saved);
  const { dialog: unsavedDialog } = useUnsavedChanges(dirty);
  const errors = validateValues(draft);
  const patch = changedValues(draft, saved);
  const providerDirty =
    clientId.trim() !== provider.clientId ||
    secret !== "" ||
    JSON.stringify(domains) !== JSON.stringify(provider.allowedDomains) ||
    JSON.stringify(emails) !== JSON.stringify(provider.allowedEmails);

  const googleOn = draft["auth.google_enabled"];
  const canEnableGoogle =
    google.enableBlockers.length === 0 && !initial.overrides.ssoDisabled;
  const preview = useMemo<PublicLoginConfig>(
    () => ({
      ...initial.preview,
      methods: { password: draft["auth.password_enabled"], google: googleOn },
    }),
    [initial.preview, draft, googleOn],
  );

  const set = <K extends keyof AuthSettingsValues>(
    key: K,
    value: AuthSettingsValues[K],
  ) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setStatus(null);
  };

  async function refresh() {
    const fresh = await fetch("/api/settings/auth", { cache: "no-store" })
      .then((r) => r.json())
      .catch(() => null);
    if (fresh?.success) {
      setProvider(fresh.provider);
      setGoogle(fresh.google);
    }
    router.refresh();
  }

  async function saveSettings() {
    setSaving(true);
    try {
      const res = await fetch("/api/settings/auth", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ changes: patch, confirmed: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setStatus({
          ok: false,
          text: data.message ?? "Nothing was saved.",
          errors: Object.values((data.errors ?? {}) as Record<string, string>),
        });
        return;
      }
      setSaved(draft);
      setStatus({
        ok: true,
        text: data.changed?.length
          ? "Authentication settings saved."
          : "Nothing to save.",
      });
      await refresh();
    } catch {
      setStatus({
        ok: false,
        text: "Network error. Nothing was confirmed saved; please try again.",
      });
    } finally {
      setSaving(false);
      setConfirming(null);
    }
  }

  async function saveProvider() {
    setSaving(true);
    try {
      const res = await fetch("/api/settings/auth/google", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: clientId.trim(),
          ...(secret !== "" ? { clientSecret: secret } : {}),
          allowedDomains: domains,
          allowedEmails: emails,
          confirmed: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setStatus({
          ok: false,
          text: data.message ?? "Nothing was saved.",
          errors: Object.values((data.errors ?? {}) as Record<string, string>),
        });
        return;
      }
      setSecret("");
      setProvider(data.provider);
      setDomains(data.provider.allowedDomains);
      setEmails(data.provider.allowedEmails);
      // A provider change switches Google off until it is verified and enabled again; the page shows what the server now holds.
      if (data.verification_reset)
        setDraft((d) => ({ ...d, "auth.google_enabled": false }));
      setSaved((s) =>
        data.verification_reset ? { ...s, "auth.google_enabled": false } : s,
      );
      setStatus({
        ok: true,
        text: data.changed?.length
          ? "Provider settings saved. Google sign-in is off until you run the test sign-in and switch it on again."
          : "Nothing to save.",
      });
      await refresh();
    } catch {
      setStatus({
        ok: false,
        text: "Network error. Nothing was confirmed saved; please try again.",
      });
    } finally {
      setSaving(false);
      setConfirming(null);
    }
  }

  async function runTest() {
    setTesting(true);
    setStatus(null);
    try {
      const res = await fetch("/api/auth/google/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent: "test", next: "/settings/auth" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && typeof data.url === "string") {
        window.location.assign(data.url);
        return;
      }
      setStatus({
        ok: false,
        text: data.message ?? "Could not start the test sign-in.",
      });
    } catch {
      setStatus({ ok: false, text: "Network error. Please try again." });
    } finally {
      setTesting(false);
    }
  }

  function addDomain() {
    const d = domainInput.trim().toLowerCase();
    if (d && !domains.includes(d)) setDomains([...domains, d]);
    setDomainInput("");
  }

  function addEmail() {
    const e = emailInput.trim().toLowerCase();
    if (e && !emails.includes(e)) setEmails([...emails, e]);
    setEmailInput("");
  }

  const badge = STATE_BADGE[provider.state];
  const blocked = Object.keys(errors).length > 0;

  return (
    <div className="space-y-6">
      {unsavedDialog}
      {confirming === "settings" && (
        <Confirm
          title="Save authentication settings?"
          lines={describeChanges(patch)}
          busy={saving}
          onConfirm={() => void saveSettings()}
          onCancel={() => setConfirming(null)}
        />
      )}
      {confirming === "provider" && (
        <Confirm
          title="Save Google provider settings?"
          lines={[
            "Saving clears the provider's verification and switches Google sign-in off until you run the test sign-in and switch it on again.",
            "Email and password sign-in is not affected.",
          ]}
          busy={saving}
          onConfirm={() => void saveProvider()}
          onCancel={() => setConfirming(null)}
        />
      )}

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">
            Authentication &amp; SSO
          </h1>
          <p className="mt-1 max-w-xl text-sm text-slate-500">
            How people sign in, and how long a sign-in lasts. Nothing changes
            until you save.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {dirty && !saving && (
            <span className="text-xs font-medium text-amber-700">
              Unsaved changes
            </span>
          )}
          <button
            type="button"
            className={BTN_GHOST}
            disabled={!dirty || saving}
            onClick={() => {
              setDraft(saved);
              setStatus(null);
            }}
          >
            Discard changes
          </button>
          <button
            type="button"
            className={BTN_PRIMARY}
            disabled={!dirty || saving || blocked}
            onClick={() => setConfirming("settings")}
          >
            Save changes
          </button>
        </div>
      </div>

      {(initial.overrides.passwordLoginForced ||
        initial.overrides.ssoDisabled) && (
        <div
          role="note"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          {initial.overrides.passwordLoginForced && (
            <p>
              The server is forcing email and password sign-in on
              (AUTH_FORCE_PASSWORD_LOGIN), whatever is set below.
            </p>
          )}
          {initial.overrides.ssoDisabled && (
            <p>
              The server has switched Google sign-in off (AUTH_SSO_DISABLED),
              whatever is set below.
            </p>
          )}
        </div>
      )}

      <div aria-live="polite" role="status" className="empty:hidden">
        {status?.ok && (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            {status.text}
          </p>
        )}
      </div>
      {status && !status.ok && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
        >
          <p className="font-medium">{status.text}</p>
          {status.errors && status.errors.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {status.errors.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start">
        <div className="space-y-6">
          <section className={CARD} aria-labelledby="methods-title">
            <h2
              id="methods-title"
              className="text-base font-semibold text-slate-900"
            >
              Sign-in methods
            </h2>
            {draft["auth.password_enabled"] !== googleOn && (
              <p className="mt-2 text-sm text-slate-600" id="methods-last-note">
                {draft["auth.password_enabled"] ? "Email & password" : "Google"} is the only sign-in method on, so it can&apos;t be switched off. Turn another method on first.
              </p>
            )}
            <div className="mt-4 divide-y divide-slate-100">
              <Row
                title="Email & password"
                hint="The built-in sign-in. If you switch it off, administrators must be able to sign in with Google."
                control={
                  <Switch
                    id="method-password"
                    label="Email and password"
                    checked={draft["auth.password_enabled"]}
                    // The last method that is on cannot be switched off: sign-in needs at least one.
                    disabled={draft["auth.password_enabled"] && !googleOn}
                    onChange={(v) => set("auth.password_enabled", v)}
                  />
                }
              />
              <Row
                title="Google"
                hint={
                  <>
                    <span
                      className={`mr-2 inline-block rounded-full px-2 py-0.5 text-xs font-medium ${badge.cls}`}
                    >
                      {badge.label}
                    </span>
                    {googleOn ? "On" : "Off"}
                    {!googleOn &&
                      !canEnableGoogle &&
                      google.enableBlockers.length > 0 && (
                        <ul className="mt-1 list-disc pl-5 text-xs text-slate-500">
                          {google.enableBlockers.map((b) => (
                            <li key={b}>{b}</li>
                          ))}
                        </ul>
                      )}
                  </>
                }
                control={
                  <>
                    <button
                      type="button"
                      className={BTN_GHOST}
                      aria-expanded={panelOpen}
                      aria-controls="google-panel"
                      onClick={() => setPanelOpen((o) => !o)}
                    >
                      {panelOpen ? "Hide settings" : "Settings"}
                    </button>
                    <Switch
                      id="method-google"
                      label="Google sign-in"
                      checked={googleOn}
                      disabled={(!googleOn && !canEnableGoogle) || (googleOn && !draft["auth.password_enabled"])}
                      onChange={(v) => set("auth.google_enabled", v)}
                    />
                  </>
                }
              >
                {panelOpen && (
                  <div
                    id="google-panel"
                    className="mt-4 space-y-4 rounded-lg bg-slate-50 p-4"
                  >
                    <div>
                      <label
                        htmlFor="g-client-id"
                        className="mb-1 block text-sm font-medium text-slate-700"
                      >
                        Client ID
                      </label>
                      <input
                        id="g-client-id"
                        className={INPUT}
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                        placeholder="1234567890-abc.apps.googleusercontent.com"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="g-secret"
                        className="mb-1 block text-sm font-medium text-slate-700"
                      >
                        Client secret
                      </label>
                      <input
                        id="g-secret"
                        type="password"
                        className={INPUT}
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                        placeholder={
                          provider.secretSaved
                            ? "Saved: leave blank to keep it"
                            : "Paste the client secret"
                        }
                        autoComplete="new-password"
                      />
                      <p className="mt-1 text-xs text-slate-500">
                        Stored encrypted and never shown again.
                      </p>
                    </div>
                    <div>
                      <label
                        htmlFor="g-domain"
                        className="mb-1 block text-sm font-medium text-slate-700"
                      >
                        Allowed domains
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {domains.map((d) => (
                          <span
                            key={d}
                            className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs font-medium text-slate-700 ring-1 ring-slate-200"
                          >
                            {d}
                            <button
                              type="button"
                              aria-label={`Remove ${d}`}
                              className="text-slate-400 hover:text-slate-700"
                              onClick={() =>
                                setDomains(domains.filter((x) => x !== d))
                              }
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                      <div className="mt-2 flex gap-2">
                        <input
                          id="g-domain"
                          className={INPUT}
                          value={domainInput}
                          onChange={(e) => setDomainInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              addDomain();
                            }
                          }}
                          placeholder="example.com"
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          className={BTN_GHOST}
                          onClick={addDomain}
                          disabled={domainInput.trim() === ""}
                        >
                          Add
                        </button>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        Only Google Workspace accounts at these domains may use
                        Google sign-in.
                      </p>
                      {domains.length === 0 && (
                        <p className="mt-1 text-xs font-medium text-amber-800">
                          No domain restriction: any Google account may attempt
                          to sign in. It still cannot enter an account it is not
                          connected to.
                        </p>
                      )}
                    </div>
                    <div>
                      <label
                        htmlFor="g-email"
                        className="mb-1 block text-sm font-medium text-slate-700"
                      >
                        Allowed accounts (outside the domains)
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {emails.map((m) => (
                          <span
                            key={m}
                            className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs font-medium text-slate-700 ring-1 ring-slate-200"
                          >
                            {m}
                            <button
                              type="button"
                              aria-label={`Remove ${m}`}
                              className="text-slate-400 hover:text-slate-700"
                              onClick={() =>
                                setEmails(emails.filter((x) => x !== m))
                              }
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                      <div className="mt-2 flex gap-2">
                        <input
                          id="g-email"
                          type="email"
                          className={INPUT}
                          value={emailInput}
                          onChange={(e) => setEmailInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              addEmail();
                            }
                          }}
                          placeholder="name@gmail.com"
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          className={BTN_GHOST}
                          onClick={addEmail}
                          disabled={emailInput.trim() === ""}
                        >
                          Add
                        </button>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        These exact Google accounts may use Google sign-in even
                        though they are not at an allowed domain (a contractor
                        on a personal address, say). They still need an account
                        here, or an approved request when registration is on.
                        Changing this list does not switch Google off.
                      </p>
                    </div>
                    <div>
                      <p className="mb-1 text-sm font-medium text-slate-700">
                        Redirect URI
                      </p>
                      <code className="block break-all rounded bg-white px-2 py-1 text-xs text-slate-700 ring-1 ring-slate-200">
                        {provider.redirectUri ??
                          "Set APP_PUBLIC_URL on the server first."}
                      </code>
                      <p className="mt-1 text-xs text-slate-500">
                        Add this exactly as an authorised redirect URI in your
                        Google Cloud OAuth client.
                      </p>
                    </div>
                    {provider.lastFailure && provider.state === "failed" && (
                      <p className="text-xs text-red-700">
                        Last test failed (
                        {FAILURES[provider.lastFailure.code] ??
                          provider.lastFailure.code}
                        ).
                      </p>
                    )}
                    {provider.verifiedAt && (
                      <p className="text-xs text-slate-500">
                        Verified{" "}
                        {new Date(provider.verifiedAt).toLocaleString()}.
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={BTN_PRIMARY}
                        disabled={!providerDirty || saving}
                        onClick={() => setConfirming("provider")}
                      >
                        Save provider settings
                      </button>
                      <button
                        type="button"
                        className={BTN_GHOST}
                        disabled={
                          testing ||
                          providerDirty ||
                          provider.state === "unconfigured"
                        }
                        onClick={() => void runTest()}
                        title={
                          providerDirty
                            ? "Save the provider settings first"
                            : undefined
                        }
                      >
                        {testing ? "Opening Google…" : "Run test sign-in"}
                      </button>
                    </div>
                    <p className="text-xs text-slate-500">
                      To switch Google on: save the provider settings, run the
                      test sign-in, connect your own Google account under My
                      account, then turn the switch on and save.
                    </p>
                  </div>
                )}
              </Row>
            </div>
          </section>

          <section className={CARD} aria-labelledby="reg-title">
            <h2
              id="reg-title"
              className="text-base font-semibold text-slate-900"
            >
              Registration
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Decide what happens when someone signs in with Google and has no account yet. Only people from the allowed
              domains above can ever register.
            </p>
            <fieldset className="mt-4 space-y-2">
              <legend className="sr-only">Registration mode</legend>
              {(
                [
                  ["disabled", "Disabled", "Nobody can register. An administrator creates every account."],
                  ["invitation", "Invitation only", "An administrator creates each account in advance."],
                  ["approval", "Approval", "People from an allowed domain can request access; an administrator approves or rejects each request."],
                ] as const
              ).map(([value, label, hint]) => (
                <label key={value} className="flex items-start gap-2 text-sm text-slate-700">
                  <input
                    type="radio"
                    name="registration-mode"
                    className="mt-1"
                    checked={draft["registration.mode"] === value}
                    onChange={() => set("registration.mode", value)}
                  />
                  <span>
                    <span className="font-medium text-slate-900">{label}</span>
                    <span className="block text-xs text-slate-500">{hint}</span>
                  </span>
                </label>
              ))}
              {draft["registration.mode"] === "approval" && (!googleOn || domains.length === 0) && (
                <p role="alert" className="text-xs text-amber-700">
                  Approval needs Google sign-in switched on and at least one allowed domain saved. Saving is refused until both are in place.
                </p>
              )}
              <p className="pt-1 text-sm text-slate-500">
                Default role for new accounts: <strong className="text-slate-700">User</strong> (least access). The approver picks the final role.
              </p>
              <p className="text-sm">
                <a href="/settings/users/registrations" className="font-medium text-blue-700 hover:underline">
                  Review registration requests{initial.pendingRegistrations ? ` (${initial.pendingRegistrations} pending)` : ""} →
                </a>
              </p>
            </fieldset>
          </section>

          <section className={CARD} aria-labelledby="sec-title">
            <h2
              id="sec-title"
              className="text-base font-semibold text-slate-900"
            >
              Sessions &amp; security
            </h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {NUMBER_FIELDS.map((f) => (
                <div key={f.key}>
                  <label
                    htmlFor={f.key}
                    className="mb-1 block text-sm font-medium text-slate-700"
                  >
                    {f.label}
                  </label>
                  <input
                    id={f.key}
                    type="number"
                    inputMode="numeric"
                    className={INPUT}
                    value={Number.isNaN(draft[f.key]) ? "" : draft[f.key]}
                    min={f.allowZero ? 0 : f.min}
                    max={f.max}
                    onChange={(e) =>
                      set(
                        f.key,
                        e.target.value === "" ? NaN : Number(e.target.value),
                      )
                    }
                    aria-invalid={Boolean(errors[f.key])}
                    aria-describedby={`${f.key}-hint`}
                  />
                  <p
                    id={`${f.key}-hint`}
                    className={`mt-1 text-xs ${errors[f.key] ? "text-red-700" : "text-slate-500"}`}
                  >
                    {errors[f.key] ?? f.hint}
                  </p>
                </div>
              ))}
            </div>
          </section>
        </div>

        <aside
          className={`${CARD} lg:sticky lg:top-20`}
          aria-labelledby="auth-preview-title"
        >
          <h2
            id="auth-preview-title"
            className="text-base font-semibold text-slate-900"
          >
            Login preview
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            What visitors see with the methods above.
          </p>
          <div
            className="mt-4 overflow-hidden rounded-xl border border-slate-200"
            inert
            aria-hidden="true"
            data-testid="login-preview"
          >
            <LoginForm config={preview} preview compact />
          </div>
        </aside>
      </div>
    </div>
  );
}
