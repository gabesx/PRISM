"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import SquadRosterEditor, { type SquadRosterEditorProps } from "./SquadRosterEditor";
import GithubRosterMapper from "./GithubRosterMapper";
import PersonLeaveEditor from "./PersonLeaveEditor";

const TABS = ["Roster", "GitHub mapping", "On leave"] as const;
type Tab = (typeof TABS)[number];

export type TeamRosterTabsProps = SquadRosterEditorProps & { holidayYmds?: string[] };

function tabFromParam(value: string | null): Tab {
  if (value === "github") return "GitHub mapping";
  if (value === "leave") return "On leave";
  return "Roster";
}

function TeamRosterTabsInner({ holidayYmds = [], ...props }: TeamRosterTabsProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tab = tabFromParam(searchParams.get("tab"));

  function selectTab(next: Tab) {
    if (next === "GitHub mapping") router.push("/settings/squad?tab=github");
    else if (next === "On leave") router.push("/settings/squad?tab=leave");
    else router.push("/settings/squad");
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-100 pb-3" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => selectTab(t)}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
              tab === t ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === "Roster" ? (
        <SquadRosterEditor {...props} />
      ) : tab === "GitHub mapping" ? (
        <GithubRosterMapper />
      ) : (
        <PersonLeaveEditor jiraUsers={props.jiraUsers} holidayYmds={holidayYmds} />
      )}
    </div>
  );
}

export default function TeamRosterTabs(props: TeamRosterTabsProps) {
  return (
    <Suspense>
      <TeamRosterTabsInner {...props} />
    </Suspense>
  );
}
