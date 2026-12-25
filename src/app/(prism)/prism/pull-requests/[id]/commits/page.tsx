import { notFound } from "next/navigation";
import CommitsView from "@/components/prism/pulls/detail/CommitsView";
import PrDetailFrame from "@/components/prism/pulls/detail/PrDetailFrame";
import { pageContext, tabMetadata, type PageProps } from "@/components/prism/pulls/detail/pageContext";
import { loadCommits } from "@/lib/prism/pulls/detail";

export const dynamic = "force-dynamic";

export const generateMetadata = tabMetadata("Commits");

/** Commits: read from GitHub when the tab is opened (authorised first, then cached briefly), not stored. */
export default async function CommitsPage({ params, searchParams }: PageProps) {
  const { user, id, pr, from, now } = await pageContext(params, searchParams);
  const result = await loadCommits(user.id, id);
  if (!result) notFound();
  return (
    <PrDetailFrame pr={pr} active="commits" from={from} now={now}>
      <CommitsView result={result} now={now} />
    </PrDetailFrame>
  );
}
