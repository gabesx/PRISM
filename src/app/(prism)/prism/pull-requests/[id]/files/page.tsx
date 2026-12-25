import { notFound } from "next/navigation";
import FailureNotice from "@/components/prism/pulls/detail/FailureNotice";
import FilesView from "@/components/prism/pulls/detail/FilesView";
import { MentionProvider } from "@/components/prism/pulls/detail/MentionPeople";
import PrDetailFrame from "@/components/prism/pulls/detail/PrDetailFrame";
import { pageContext, tabMetadata, type PageProps } from "@/components/prism/pulls/detail/pageContext";
import { loadFiles } from "@/lib/prism/pulls/detail";
import { loadNotes } from "@/lib/prism/pulls/notes";
import { parseFilesParams } from "@/lib/prism/pulls/filesParams";

export const dynamic = "force-dynamic";

export const generateMetadata = tabMetadata("Files changed");

/** Files changed: read from GitHub when the tab is opened (authorised first, then cached briefly), not stored. */
export default async function FilesPage({ params, searchParams }: PageProps) {
  const { user, id, pr, from, now } = await pageContext(params, searchParams);
  const sp = await searchParams;
  const [result, notes] = await Promise.all([loadFiles(user.id, id), loadNotes(user, id)]);
  if (!result) notFound();
  return (
    <PrDetailFrame pr={pr} active="files" from={from} now={now}>
      {result.ok ? <MentionProvider people={notes?.people ?? []}><FilesView id={id} data={result.data} params={parseFilesParams(sp)} from={from} now={now} notes={notes} docsRepo={pr.isFork ? null : pr.repositoryGithubId} /></MentionProvider> : <FailureNotice reason={result.reason} what="list changed files" />}
    </PrDetailFrame>
  );
}
