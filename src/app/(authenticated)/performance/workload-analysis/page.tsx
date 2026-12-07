import Link from "next/link";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import WorkloadAnalysisView from "@/components/performance/WorkloadAnalysisView";
import WorkloadOverviewView from "@/components/performance/WorkloadOverviewView";
import WorkloadProjectsView from "@/components/performance/WorkloadProjectsView";
import { todayStr } from "@/lib/performance/dates";
import { parsePeople, parseProjects } from "@/lib/performance/workloadFilters";

export const dynamic = "force-dynamic";

const TABS = [
  { id: "form", label: "Person form" },
  { id: "overview", label: "Team overview" },
  { id: "projects", label: "Tribe / squad" },
] as const;

export default async function WorkloadAnalysisPage({ searchParams }: { searchParams: Promise<{ person?: string; year?: string; tab?: string; view?: string; tribe?: string; squad?: string; engineer?: string | string[]; project?: string | string[] }> }) {
  const user = await getCurrentUser();
  if (!user) return null;

  const params = await searchParams;
  const tab = params.tab === "overview" ? "overview" : params.tab === "projects" ? "projects" : "form";
  // ?view=project / full is an explicit choice; with neither, the form falls back to what this browser last chose.
  const initialProjectOnly = params.view === "project" ? true : params.view === "full" ? false : undefined;
  const currentYear = Number(todayStr().slice(0, 4));
  const askedYear = Number(params.year);
  const initialYear = Number.isInteger(askedYear) && askedYear >= 2000 && askedYear <= currentYear ? askedYear : currentYear;
  const askedPerson = Number(params.person);
  const initialPerson = Number.isInteger(askedPerson) && askedPerson > 0 ? String(askedPerson) : "";

  return (
    <div className="max-w-[1280px] mx-auto px-4 py-4 space-y-4">
      <div className="bg-white rounded-xl shadow-sm px-6 pt-5">
        <div className="text-xs text-slate-500 mb-1">Engineering capacity</div>
        <h1 className="text-3xl font-bold text-slate-900 tracking-tight">Workload Analysis</h1>
        <p className="text-sm text-slate-500 mt-1 max-w-2xl">
          {tab === "form"
            ? "Per-position job description and monthly man-hour analysis (Analisa Beban Kerja). Pick a person to list their epics under PROJECT BASIC and fill in their details. The other sections, hours and Google Calendar data come later."
            : tab === "projects"
              ? "PROJECT BASIC for a whole tribe or squad: every member\u2019s epics added together, with each project\u2019s hours summed."
              : "Everyone\u2019s man-hours, man power needed, leave and sign-off status for a year, from the same numbers each person\u2019s Analisa Beban Kerja form shows. People who weren\u2019t employed that year are left out."}
        </p>
        <nav aria-label="Workload Analysis" className="mt-4 flex gap-1 overflow-x-auto overflow-y-hidden">
          {TABS.map((t) => {
            const active = t.id === tab;
            return (
              <Link
                key={t.id}
                href={`/performance/workload-analysis?tab=${t.id}&year=${initialYear}`}
                aria-current={active ? "page" : undefined}
                className={`shrink-0 whitespace-nowrap px-4 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? "text-slate-900 shadow-[inset_0_-2px_0_0_var(--color-slate-900)]"
                    : "text-slate-500 hover:text-slate-800 hover:shadow-[inset_0_-2px_0_0_var(--color-slate-300)]"
                }`}
              >
                {t.label}
              </Link>
            );
          })}
        </nav>
      </div>
      {tab === "form" ? (
        <WorkloadAnalysisView
          currentYear={currentYear}
          initialYear={initialYear}
          initialPerson={initialPerson}
          initialProjectOnly={initialProjectOnly}
          canManageCalendars={hasPermission(user, "manage_settings")}
        />
      ) : tab === "projects" ? (
        <WorkloadProjectsView
          currentYear={currentYear}
          initialYear={initialYear}
          initialTribe={params.tribe?.slice(0, 100) ?? ""}
          initialSquad={params.squad?.slice(0, 100) ?? ""}
          initialPeople={parsePeople(params.engineer)}
          initialProjects={parseProjects(params.project)}
        />
      ) : (
        <WorkloadOverviewView currentYear={currentYear} initialYear={initialYear} />
      )}
    </div>
  );
}
