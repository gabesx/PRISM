import type { Metadata } from "next";
import { notFound } from "next/navigation";
import FilesView from "@/components/prism/pulls/detail/FilesView";
import { MentionProvider } from "@/components/prism/pulls/detail/MentionPeople";
import PrDetailFrame from "@/components/prism/pulls/detail/PrDetailFrame";
import { pageContext } from "@/components/prism/pulls/detail/pageContext";
import { loadFiles } from "@/lib/prism/pulls/detail";
import { loadNotes } from "@/lib/prism/pulls/notes";
import { parseFilesParams } from "@/lib/prism/pulls/filesParams";

export const dynamic = "force-dynamic";

/** The tab title names the pull request and the tab (the same cached load as the page below). */
export async function generateMetadata({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<Metadata> {
  const { pr } = await pageContext(params, searchParams);
  return { title: `Files changed · #${pr.number} ${pr.title}` };
}

const REASON: Record<string, string> = {
  not_configured: "The GitHub connection is not configured on this server.",
  permissions: "PRISM does not currently hold the read access it needs to list changed files.",
  rate_limited: "GitHub asked PRISM to wait (rate limit). Try again in a few minutes.",
  not_found: "GitHub no longer has this pull request or repository for PRISM.",
  unavailable: "GitHub could not be reached just now. Try again in a moment.",
};

/** Files changed: read from GitHub when the tab is opened (authorised first, then cached briefly), not stored. */
export default async function FilesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, id, pr, from, now } = await pageContext(params, searchParams);
  const sp = await searchParams;
  const [result, notes] = await Promise.all([loadFiles(user.id, id), loadNotes(user, id)]);
  if (!result) notFound();
  return (
    <PrDetailFrame pr={pr} active="files" from={from} now={now}>
      {result.ok ? <MentionProvider people={notes?.people ?? []}><FilesView id={id} data={result.data} params={parseFilesParams(sp)} from={from} now={now} notes={notes} /></MentionProvider> : <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{REASON[result.reason] ?? REASON.unavailable}</p>}
    </PrDetailFrame>
  );
}
