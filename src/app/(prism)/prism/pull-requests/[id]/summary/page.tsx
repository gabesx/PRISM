import type { Metadata } from "next";
import PrDetailFrame from "@/components/prism/pulls/detail/PrDetailFrame";
import SummaryView from "@/components/prism/pulls/detail/SummaryView";
import { pageContext } from "@/components/prism/pulls/detail/pageContext";

export const dynamic = "force-dynamic";

/** The tab title names the pull request and the tab (the same cached load as the page below). */
export async function generateMetadata({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<Metadata> {
  const { pr } = await pageContext(params, searchParams);
  return { title: `Summary · #${pr.number} ${pr.title}` };
}

/** Summary: GitHub's description and metadata for the pull request. Nothing generated. */
export default async function SummaryPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { pr, from, now } = await pageContext(params, searchParams);
  return (
    <PrDetailFrame pr={pr} active="summary" from={from} now={now}>
      <SummaryView pr={pr} now={now} />
    </PrDetailFrame>
  );
}
