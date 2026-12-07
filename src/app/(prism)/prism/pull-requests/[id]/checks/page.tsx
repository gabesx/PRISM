import ChecksView from "@/components/prism/pulls/detail/ChecksView";
import PrDetailFrame from "@/components/prism/pulls/detail/PrDetailFrame";
import { pageContext } from "@/components/prism/pulls/detail/pageContext";

export const dynamic = "force-dynamic";

/** Checks: the check runs and commit statuses of the head commit, from the synchronised copy. */
export default async function ChecksPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { pr, from, now } = await pageContext(params, searchParams);
  return (
    <PrDetailFrame pr={pr} active="checks" from={from} now={now}>
      <ChecksView summary={pr.checks} headSha={pr.headSha} />
    </PrDetailFrame>
  );
}
