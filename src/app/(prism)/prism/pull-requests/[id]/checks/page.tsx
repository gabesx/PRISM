import ChecksView from "@/components/prism/pulls/detail/ChecksView";
import PrDetailFrame from "@/components/prism/pulls/detail/PrDetailFrame";
import { pageContext, tabMetadata, type PageProps } from "@/components/prism/pulls/detail/pageContext";

export const dynamic = "force-dynamic";

export const generateMetadata = tabMetadata("Checks");

/** Checks: the check runs and commit statuses of the head commit, from the synchronised copy. */
export default async function ChecksPage({ params, searchParams }: PageProps) {
  const { pr, from, now } = await pageContext(params, searchParams);
  return (
    <PrDetailFrame pr={pr} active="checks" from={from} now={now}>
      <ChecksView summary={pr.checks} headSha={pr.headSha} />
    </PrDetailFrame>
  );
}
