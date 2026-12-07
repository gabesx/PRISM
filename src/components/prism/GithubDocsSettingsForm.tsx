"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  SETTINGS_INPUT_CLASS,
  SettingsCheckboxCard,
  SettingsField,
  SettingsSaveBar,
  SettingsSectionCard,
} from "./SettingsUi";

type Props = {
  appId: string;
  privateKeySaved: boolean;
  webhookSecretSaved: boolean;
  clientId: string;
  userLinkEnabled: boolean;
  clientSecretSaved: boolean;
  readOnly: boolean;
  /** Read-only setup status, rendered above the form. */
  status?: ReactNode;
};

/** The one place the GitHub App is configured: its id, private key and webhook secret, and the OAuth client GitHub Docs uses. Saved through /api/prism/config. */
export default function GithubDocsSettingsForm({ appId, privateKeySaved, webhookSecretSaved, clientId, userLinkEnabled, clientSecretSaved, readOnly, status }: Props) {
  const router = useRouter();
  const [values, setValues] = useState({ appId, privateKey: "", webhookSecret: "", clientId, userLinkEnabled, clientSecret: "" });
  const [baseline, setBaseline] = useState(values);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const dirty = JSON.stringify(values) !== JSON.stringify(baseline);

  async function save() {
    if (saving) return;
    setSaving(true);
    setResult(null);
    try {
      const res = await fetch("/api/prism/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appId: values.appId, privateKey: values.privateKey, webhookSecret: values.webhookSecret, docsClientId: values.clientId, docsUserLinkEnabled: values.userLinkEnabled, docsClientSecret: values.clientSecret }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const confirmed = { ...values, clientSecret: "", privateKey: "", webhookSecret: "" };
        setValues(confirmed);
        setBaseline(confirmed);
        setResult({ ok: true, msg: "Settings saved." });
        router.refresh();
      } else {
        setResult({ ok: false, msg: data.message ?? "Failed to save settings." });
      }
    } catch {
      setResult({ ok: false, msg: "Network error. Please try again." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {status}
      <SettingsSectionCard title="PRISM GitHub App">
        <div className="grid gap-4 sm:grid-cols-2">
          <SettingsField label="GitHub App ID" htmlFor="prism.github.app_id" hint="The number at the top of the App's page in GitHub (not the Client ID).">
            <input id="prism.github.app_id" type="text" inputMode="numeric" autoComplete="off" disabled={readOnly} value={values.appId} onChange={(e) => setValues((v) => ({ ...v, appId: e.target.value }))} className={SETTINGS_INPUT_CLASS} />
          </SettingsField>
          <SettingsField label="Webhook secret" htmlFor="prism.github.webhook_secret" hint="The same value as the App's webhook secret in GitHub, at least 16 characters. Stored encrypted and never shown again; leave blank to keep the saved one.">
            <input id="prism.github.webhook_secret" type="password" autoComplete="off" disabled={readOnly} value={values.webhookSecret} placeholder={webhookSecretSaved ? "Saved — leave blank to keep" : ""} onChange={(e) => setValues((v) => ({ ...v, webhookSecret: e.target.value }))} className={SETTINGS_INPUT_CLASS} />
          </SettingsField>
          <div className="sm:col-span-2">
            <SettingsField label="GitHub App private key" htmlFor="prism.github.private_key" hint="Paste the whole .pem file GitHub gave you (BEGIN and END lines included). Stored encrypted and never shown again; leave blank to keep the saved one.">
              <textarea id="prism.github.private_key" rows={4} autoComplete="off" spellCheck={false} disabled={readOnly} value={values.privateKey} placeholder={privateKeySaved ? "Saved — leave blank to keep" : "-----BEGIN RSA PRIVATE KEY-----"} onChange={(e) => setValues((v) => ({ ...v, privateKey: e.target.value }))} className={`${SETTINGS_INPUT_CLASS} font-mono text-xs`} />
            </SettingsField>
          </div>
          <SettingsField label="GitHub App client ID" htmlFor="prism.docs.client_id" hint="From the PRISM GitHub App's settings page in GitHub. Used by PRISM > GitHub Docs so each person reads with their own GitHub access.">
            <input id="prism.docs.client_id" type="text" disabled={readOnly} value={values.clientId} onChange={(e) => setValues((v) => ({ ...v, clientId: e.target.value }))} className={SETTINGS_INPUT_CLASS} />
          </SettingsField>
          <SettingsField label="GitHub App client secret" htmlFor="prism.docs.client_secret" hint="Stored encrypted and never shown again; leave blank to keep the saved one.">
            <input id="prism.docs.client_secret" type="password" autoComplete="off" disabled={readOnly} value={values.clientSecret} placeholder={clientSecretSaved ? "Saved — leave blank to keep" : ""} onChange={(e) => setValues((v) => ({ ...v, clientSecret: e.target.value }))} className={SETTINGS_INPUT_CLASS} />
          </SettingsField>
          <div className="sm:col-span-2">
            <SettingsCheckboxCard
              id="prism.docs.user_link_enabled"
              label="Let people link their own GitHub account (Settings)"
              hint="Off hides the Integrations tab and refuses new links. People who already linked keep reading and can still disconnect."
              checked={values.userLinkEnabled}
              disabled={readOnly}
              onChange={(checked) => setValues((v) => ({ ...v, userLinkEnabled: checked }))}
            />
          </div>
        </div>
      </SettingsSectionCard>
      {!readOnly && <SettingsSaveBar state={saving ? "saving" : result && !result.ok ? "error" : dirty ? "unsaved" : "saved"} message={result?.msg} scope="Saves the GitHub App settings." onSave={save} />}
    </div>
  );
}
