import { getCurrentUser, hasPermission } from "@/lib/auth";
import { loadTemplate } from "@/lib/performance/workloadAnalysisStore";
import { defaultTemplate } from "@/lib/performance/workloadAnalysis";
import WorkloadAnalysisSettingsForm from "@/components/WorkloadAnalysisSettingsForm";

export const dynamic = "force-dynamic";

export default async function WorkloadAnalysisSettingsPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  if (!hasPermission(user, "manage_settings")) {
    return (
      <div className="bg-white rounded-xl shadow-sm p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="text-sm text-slate-500 mt-2">
          Editing the Workload Configuration requires the <code>manage_settings</code> permission.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl shadow-sm px-6 py-5">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Workload Configuration</h1>
        <p className="text-sm text-slate-500 mt-1 max-w-2xl">
          Sections, row counts, frequencies and work hours used by every person&rsquo;s Analisa Beban Kerja form.
          Per-person details (Departemen, Jabatan, Level, remark, signatories) are filled on the page itself.
        </p>
      </div>
      <WorkloadAnalysisSettingsForm initial={await loadTemplate()} defaults={defaultTemplate()} />
    </div>
  );
}
