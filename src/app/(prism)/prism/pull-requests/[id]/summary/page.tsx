import PrDetailFrame from "@/components/prism/pulls/detail/PrDetailFrame";
import SummaryView from "@/components/prism/pulls/detail/SummaryView";
import { pageContext, tabMetadata, type PageProps } from "@/components/prism/pulls/detail/pageContext";

export const dynamic = "force-dynamic";

export const generateMetadata = tabMetadata("Summary");

/** Summary: GitHub's description and metadata for the pull request. Nothing generated. */
export default async function SummaryPage({ params, searchParams }: PageProps) {
  const { pr, from, now } = await pageContext(params, searchParams);
  return (
    <PrDetailFrame pr={pr} active="summary" from={from} now={now}>
      <SummaryView pr={pr} now={now} />
    </PrDetailFrame>
  );
}
