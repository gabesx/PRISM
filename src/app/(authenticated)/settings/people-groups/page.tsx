import { getCurrentUser } from "@/lib/auth";
import { canManagePeopleGroups, loadPeopleGroupsView } from "@/lib/performance/peopleGroups";
import PeopleGroupsForm from "@/components/PeopleGroupsForm";

export const dynamic = "force-dynamic";

export default async function PeopleGroupsPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  if (!canManagePeopleGroups(user)) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          Editing People Groups is for administrators and managers.
        </p>
      </div>
    );
  }

  const { scope, merges, details, people } = await loadPeopleGroupsView(user);

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl shadow-sm px-6 py-5">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">People Groups</h1>
        <p className="text-sm text-slate-500 mt-1 max-w-2xl">
          One person with more than one Jira account (for example an early account opened with a personal email, and the company one)
          is a group. The Workload Analysis counts a group as one person on every tab: its main account&rsquo;s form and name, and all
          its accounts&rsquo; issues and leave.{scope !== null && " You can only group the people in your own performance visibility."}
        </p>
      </div>
      <PeopleGroupsForm initial={merges} initialDetails={details} people={people} />
    </div>
  );
}
