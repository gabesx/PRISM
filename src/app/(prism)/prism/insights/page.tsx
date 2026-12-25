import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/prism/EmptyState";
import InsightsView from "@/components/prism/pulls/InsightsView";
import { prismPageUser } from "@/lib/prism/gate";
import { loadInsights } from "@/lib/prism/pulls/insights";
import { currentTime } from "@/lib/prism/time";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Insights" };

/** Insights: how pull requests move, from the synchronised copy, for the repositories the person may read. */
export default async function InsightsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await prismPageUser(); // the layout checks this too, but it does not re-run on a client-side navigation
  if (!user) notFound();
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? sp[k] : undefined);
  const now = currentTime();
  const data = await loadInsights(user, { weeks: one("weeks"), repo: one("repo") }, now);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Insights</h1>
        <p className="mt-1.5 text-base text-slate-500">How pull requests move through review. Select a number to see the pull requests behind it.</p>
      </div>
      {data ? <InsightsView data={data} now={now} /> : <EmptyState title="No repositories to show yet">Insights cover the repositories an administrator has connected. None are connected so far.</EmptyState>}
    </div>
  );
}
