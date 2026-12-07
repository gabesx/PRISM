"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  SETTINGS_INPUT_CLASS,
  SettingsCheckboxCard,
  SettingsField,
  SettingsSaveBar,
  SettingsSectionCard,
} from "./ui";

type Props = {
  clientId: string;
  userLinkEnabled: boolean;
  clientSecretSaved: boolean;
  readOnly: boolean;
  /** Read-only setup status, rendered above the form. */
  status?: ReactNode;
};

/** The one General setting PRISM owns: the GitHub App credentials GitHub Docs uses. Saved through /api/settings/config. */
export default function GithubDocsSettingsForm({ clientId, userLinkEnabled, clientSecretSaved, readOnly, status }: Props) {
  const router = useRouter();
  const [values, setValues] = useState({ clientId, userLinkEnabled, clientSecret: "" });
  const [baseline, setBaseline] = useState(values);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const dirty = JSON.stringify(values) !== JSON.stringify(baseline);

  async function save() {
    if (saving) return;
    setSaving(true);
    setResult(null);
    try {
      const res = await fetch("/api/settings/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settings: {
            "prism.docs.client_id": values.clientId,
            "prism.docs.user_link_enabled": values.userLinkEnabled,
            "prism.docs.client_secret": values.clientSecret,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        const confirmed = { ...values, clientSecret: "" };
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
      <SettingsSectionCard title="GitHub Docs (PRISM GitHub App)">
        <div className="grid gap-4 sm:grid-cols-2">
          <SettingsField label="GitHub App client ID" htmlFor="prism.docs.client_id" hint="From the PRISM GitHub App's settings page in GitHub. Used by PRISM > GitHub Docs so each person reads with their own GitHub access.">
            <input id="prism.docs.client_id" type="text" disabled={readOnly} value={values.clientId} onChange={(e) => setValues((v) => ({ ...v, clientId: e.target.value }))} className={SETTINGS_INPUT_CLASS} />
          </SettingsField>
          <SettingsField label="GitHub App client secret" htmlFor="prism.docs.client_secret" hint="Stored encrypted and never shown again; leave blank to keep the saved one.">
            <input id="prism.docs.client_secret" type="password" autoComplete="off" disabled={readOnly} value={values.clientSecret} placeholder={clientSecretSaved ? "Saved — leave blank to keep" : ""} onChange={(e) => setValues((v) => ({ ...v, clientSecret: e.target.value }))} className={SETTINGS_INPUT_CLASS} />
          </SettingsField>
          <div className="sm:col-span-2">
            <SettingsCheckboxCard
              id="prism.docs.user_link_enabled"
              label="Let people link their own GitHub account (My account > Integrations)"
              hint="Off hides the Integrations tab and refuses new links. People who already linked keep reading and can still disconnect."
              checked={values.userLinkEnabled}
              disabled={readOnly}
              onChange={(checked) => setValues((v) => ({ ...v, userLinkEnabled: checked }))}
            />
          </div>
        </div>
      </SettingsSectionCard>
      {!readOnly && <SettingsSaveBar state={saving ? "saving" : result && !result.ok ? "error" : dirty ? "unsaved" : "saved"} message={result?.msg} scope="Saves the GitHub Docs settings." onSave={save} />}
    </div>
  );
}
