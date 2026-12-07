import { getCurrentUser } from "@/lib/auth";
import { can, qualityEnabled } from "@/lib/quality/access";
import ReleaseQualityView from "@/components/performance/quality/release/ReleaseQualityView";

export const dynamic = "force-dynamic";

export default async function ReleaseQualityPage({ searchParams }: { searchParams: Promise<{ release?: string }> }) {
  const user = await getCurrentUser();
  if (!user) return null;
  if (!can(user, "quality.view")) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">403 - Forbidden</h1>
        <p className="mt-2 text-sm text-slate-500">Release quality is available to administrators, managers and supervisors.</p>
      </div>
    );
  }
  if (!(await qualityEnabled("release"))) {
    return (
      <div className="mx-auto max-w-3xl p-8 text-center">
        <h1 className="text-lg font-semibold text-slate-900">Release quality</h1>
        <p className="mt-2 text-sm text-slate-500">Release quality is switched off. An administrator can turn it on in Settings.</p>
      </div>
    );
  }
  const asked = (await searchParams).release ?? "";
  return <ReleaseQualityView initialRelease={/^\d{1,9}$/.test(asked) ? asked : ""} />;
}
