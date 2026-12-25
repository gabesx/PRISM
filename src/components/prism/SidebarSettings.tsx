"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { requestJson } from "./api";
import { SettingsCheckboxCard, SettingsSaveBar, SettingsSectionCard } from "@/components/prism/SettingsUi";
import { SIDEBAR_ENTRIES } from "@/lib/prism/sidebar";
import { useUnsaved } from "./settings/unsaved";

// Settings > Sidebar: which entries the sidebar shows, for everyone. The Pull Request List is the home page and is always shown.
// Hiding an entry only removes it from the sidebar; its page still opens by address.
export default function SidebarSettings({ hidden }: { hidden: string[] }) {
  const router = useRouter();
  const [saved, setSaved] = useState(hidden);
  const [off, setOff] = useState(hidden);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const dirty = off.length !== saved.length || off.some((i) => !saved.includes(i));
  useUnsaved(dirty);

  async function save() {
    setSaving(true);
    setResult(null);
    const r = await requestJson("/api/prism/config", { method: "PUT", body: { sidebarHidden: off }, fallback: "Could not save." });
    setResult({ ok: r.ok, msg: r.ok ? "Saved." : r.message });
    if (r.ok) {
      setSaved(off);
      router.refresh();
    }
    setSaving(false);
  }

  return (
    <div className="space-y-4">
      <SettingsSectionCard title="Sidebar entries">
        <div className="space-y-3">
          {SIDEBAR_ENTRIES.map((e) => (
            <SettingsCheckboxCard
              key={e.id}
              id={`sidebar-${e.id}`}
              label={e.label}
              hint={e.locked ? "Always shown: this is the home page." : "Show this entry in the sidebar."}
              checked={e.locked || !off.includes(e.id)}
              disabled={e.locked}
              onChange={(on) => setOff((cur) => (on ? cur.filter((i) => i !== e.id) : [...cur, e.id]))}
            />
          ))}
        </div>
      </SettingsSectionCard>
      <SettingsSaveBar state={saving ? "saving" : result && !result.ok ? "error" : dirty ? "unsaved" : "saved"} message={result?.msg} scope="Saves which sidebar entries are shown to everyone." onSave={save} />
    </div>
  );
}
