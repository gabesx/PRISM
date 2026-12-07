import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { loadActorContext } from "@/lib/performance/actor";
import { defaultStartDate, isValidDateStr } from "@/lib/performance/dates";
import UserDetailView from "@/components/performance/UserDetailView";

export const dynamic = "force-dynamic";

/** First `?start_date=`/`?end_date=` that parses, else the fallback. */
function ymdParam(raw: string | string[] | undefined, fallback: string): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && isValidDateStr(value) ? value : fallback;
}

export default async function UserPerformancePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Auth + access_performance enforced by (authenticated)/layout.
  const user = await getCurrentUser();
  if (!user) return null;

  const [{ id }, query] = await Promise.all([params, searchParams]);
  const jiraUserId = Number(id);
  if (!Number.isInteger(jiraUserId)) notFound();

  const { cfg, jiraUsers, visibleIds } = await loadActorContext(user);
  const target = jiraUsers.find((u) => u.id === jiraUserId);
  // §2.4 — out-of-scope renders 404, not 403 (prevents ID enumeration)
  if (!target || (visibleIds !== null && !visibleIds.includes(target.id))) notFound();

  const quarterStart = defaultStartDate();
  // A link from the People page carries its range along, so switching profile
  // views doesn't silently reset what the reader was looking at.
  const start = ymdParam(query.start_date, quarterStart);
  const end = ymdParam(query.end_date, "");

  return (
    <UserDetailView
      userId={jiraUserId}
      userName={target.name}
      defaultStartDate={start}
      defaultEndDate={end}
      jiraBrowseBase={cfg.jiraUrl}
      issuesPerPageOptions={["50", "100", "200", "all"]}
      defaultPerPage={String(cfg.userIssuesPerPage)}
    />
  );
}
