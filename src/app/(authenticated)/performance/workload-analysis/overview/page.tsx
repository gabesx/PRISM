import { redirect } from "next/navigation";

/** The overview is now a tab of the Workload Analysis page; old links and bookmarks land there. */
export default async function WorkloadOverviewPage({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const year = Number((await searchParams).year);
  redirect(`/performance/workload-analysis?tab=overview${Number.isInteger(year) && year > 0 ? `&year=${year}` : ""}`);
}
