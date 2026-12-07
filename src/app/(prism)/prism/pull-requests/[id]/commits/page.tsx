import type { Metadata } from "next";
import { notFound } from "next/navigation";
import CommitsView from "@/components/prism/pulls/detail/CommitsView";
import PrDetailFrame from "@/components/prism/pulls/detail/PrDetailFrame";
import { pageContext } from "@/components/prism/pulls/detail/pageContext";
import { loadCommits } from "@/lib/prism/pulls/detail";

export const dynamic = "force-dynamic";

/** The tab title names the pull request and the tab (the same cached load as the page below). */
export async function generateMetadata({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<Metadata> {
  const { pr } = await pageContext(params, searchParams);
  return { title: `Commits · #${pr.number} ${pr.title}` };
}

/** Commits: read from GitHub when the tab is opened (authorised first, then cached briefly), not stored. */
export default async function CommitsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, id, pr, from, now } = await pageContext(params, searchParams);
  const result = await loadCommits(user.id, id);
  if (!result) notFound();
  return (
    <PrDetailFrame pr={pr} active="commits" from={from} now={now}>
      <CommitsView result={result} now={now} />
    </PrDetailFrame>
  );
}
