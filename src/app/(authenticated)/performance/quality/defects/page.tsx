import { getCurrentUser } from "@/lib/auth";
import { can, qualityEnabled } from "@/lib/quality/access";
import DefectsView from "@/components/performance/quality/defects/DefectsView";
import { defectFiltersFromQuery } from "@/components/performance/quality/defects/shared";

export const dynamic = "force-dynamic";

export default async function DefectIntelligencePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!can(user, "quality.view")) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 — Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Quality metrics are available to administrators, managers and supervisors.</p>
      </div>
    );
  }
  if (!(await qualityEnabled("metrics"))) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">Defect &amp; Escape Intelligence</h1>
        <p className="mt-2 text-sm text-slate-500">Quality metrics are switched off. An administrator can turn them on in Settings.</p>
      </div>
    );
  }
  return <DefectsView initial={defectFiltersFromQuery(await searchParams)} />;
}
