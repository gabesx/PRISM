"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { SettingsTabs } from "@/components/prism/SettingsUi";
import ActivityLog from "./settings/ActivityLog";
import { UnsavedGuard } from "./settings/unsaved";

const TABS = ["Integration", "Users", "Sidebar", "Activity"] as const;
type Tab = (typeof TABS)[number];
const DESCRIPTIONS: Record<Tab, string> = {
  Integration: "The GitHub App and the PRISM connection.",
  Users: "Which people can be chosen as the executor of a pull request.",
  Sidebar: "Which entries the sidebar shows to everyone.",
  Activity: "Who changed settings, repositories, executors and comments.",
};

/** `?tab=users` -> "Users"; anything else is the first tab. */
export const tabFrom = (value: string | null): Tab => TABS.find((t) => t.toLowerCase() === value) ?? "Integration";
/** This address with another tab in it; the first tab is left out. */
export function tabHref(address: string, tab: Tab): string {
  const url = new URL(address);
  if (tab === "Integration") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab.toLowerCase());
  url.hash = "";
  return `${url.pathname}${url.search}`;
}

/** Settings page sections. The open one is in the address, so a reload or a shared link comes back to it. All panels stay mounted (hidden) so unsaved edits survive a tab switch. */
export default function SettingsTabsShell({ integration, users, sidebar }: { integration: ReactNode; users: ReactNode; sidebar: ReactNode }) {
  const tab = tabFrom(useSearchParams().get("tab"));
  // Replaced, not pushed: Back leaves Settings instead of walking through the tabs. The router picks the change up without asking the server.
  const select = (t: Tab) => window.history.replaceState(null, "", tabHref(window.location.href, t));
  return (
    <UnsavedGuard>
      <div className="space-y-6">
        <SettingsTabs tabs={TABS} active={tab} onSelect={select} description={DESCRIPTIONS[tab]} />
        <div id="settings-tabpanel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`}>
          <div hidden={tab !== "Integration"} className="space-y-6">{integration}</div>
          <div hidden={tab !== "Users"}>{users}</div>
          <div hidden={tab !== "Sidebar"}>{sidebar}</div>
          <div hidden={tab !== "Activity"}><ActivityLog active={tab === "Activity"} /></div>
        </div>
      </div>
    </UnsavedGuard>
  );
}
