"use client";

import { useState, type ReactNode } from "react";
import { SettingsTabs } from "@/components/prism/SettingsUi";

const TABS = ["Integration", "Users", "Sidebar"] as const;
type Tab = (typeof TABS)[number];
const DESCRIPTIONS: Record<Tab, string> = {
  Integration: "The GitHub App and the PRISM connection.",
  Users: "Which people can be chosen as the executor of a pull request.",
  Sidebar: "Which entries the sidebar shows to everyone.",
};

/** Settings page sections. Both panels stay mounted (hidden) so unsaved edits survive a tab switch. */
export default function SettingsTabsShell({ integration, users, sidebar }: { integration: ReactNode; users: ReactNode; sidebar: ReactNode }) {
  const [tab, setTab] = useState<Tab>("Integration");
  return (
    <div className="space-y-6">
      <SettingsTabs tabs={TABS} active={tab} onSelect={setTab} description={DESCRIPTIONS[tab]} />
      <div id="settings-tabpanel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`}>
        <div hidden={tab !== "Integration"} className="space-y-6">{integration}</div>
        <div hidden={tab !== "Users"}>{users}</div>
        <div hidden={tab !== "Sidebar"}>{sidebar}</div>
      </div>
    </div>
  );
}
