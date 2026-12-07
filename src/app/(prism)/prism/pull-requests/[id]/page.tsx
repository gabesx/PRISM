import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MentionProvider } from "@/components/prism/pulls/detail/MentionPeople";
import DashboardNotes from "@/components/prism/pulls/detail/DashboardNotes";
import ConversationView from "@/components/prism/pulls/detail/ConversationView";
import PrDetailFrame from "@/components/prism/pulls/detail/PrDetailFrame";
import PrSidebar from "@/components/prism/pulls/detail/PrSidebar";
import { pageContext } from "@/components/prism/pulls/detail/pageContext";
import { loadConversation } from "@/lib/prism/pulls/detail";
import { executorChoices } from "@/lib/prism/pulls/executor";
import { loadNotes } from "@/lib/prism/pulls/notes";

export const dynamic = "force-dynamic";

/** The tab title names the pull request and the tab (the same cached load as the page below). */
export async function generateMetadata({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<Metadata> {
  const { pr } = await pageContext(params, searchParams);
  return { title: `Conversation · #${pr.number} ${pr.title}` };
}

/** Conversation: the description, comments and reviews in GitHub's order (read-only), then the dashboard-only comments, with the sidebar. */
export default async function ConversationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, id, pr, from, now } = await pageContext(params, searchParams);
  const conversation = await loadConversation(user.id, id);
  if (!conversation) notFound();
  const [choices, notes] = await Promise.all([executorChoices(user.id, id), loadNotes(user, id)]);
  return (
    <PrDetailFrame pr={pr} active="conversation" from={from} now={now}>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="space-y-4">
          <ConversationView id={pr.id} events={conversation.events} synced={conversation.synced} from={from} now={now} />
          {notes && (
            <MentionProvider people={notes.people}>
              <DashboardNotes pullRequestId={pr.id} notes={notes} now={now} />
            </MentionProvider>
          )}
        </div>
        <PrSidebar pr={pr} executorChoices={choices} />
      </div>
    </PrDetailFrame>
  );
}
