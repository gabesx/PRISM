import type { Metadata } from "next";
import { notFound } from "next/navigation";
import NotificationCentre from "@/components/prism/NotificationCentre";
import { prismPageUser } from "@/lib/prism/gate";
import { notificationPage } from "@/lib/prism/pulls/notifications";
import { currentTime } from "@/lib/prism/time";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Notifications" };

/** Everything the bell has told me, a page at a time. Only my own, and only for pull requests I can still open. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await prismPageUser();
  if (!user) notFound();
  const sp = await searchParams;
  const unreadOnly = sp.filter === "unread";
  const page = typeof sp.page === "string" && /^\d{1,5}$/.test(sp.page) ? Number(sp.page) : 1;
  const result = await notificationPage(user, { unreadOnly, page });
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Notifications</h1>
        <p className="mt-1.5 text-base text-slate-500">Mentions, replies, review requests, failed checks and pull requests you were set to do.</p>
      </div>
      <NotificationCentre result={result} unreadOnly={unreadOnly} now={currentTime()} />
    </div>
  );
}
