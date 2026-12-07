import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { loadPersonPageShell } from "@/lib/performance/actor";
import { defaultStartDate, isValidDateStr, localDateStr } from "@/lib/performance/dates";
import PersonPerformanceView from "@/components/performance/PersonPerformanceView";

export const dynamic = "force-dynamic";

/** First `?start_date=`/`?end_date=` that parses, else the fallback. */
function ymdParam(raw: string | string[] | undefined, fallback: string): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && isValidDateStr(value) ? value : fallback;
}

export default async function PersonPerformancePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();
  if (!user) return null;

  const [{ id }, query] = await Promise.all([params, searchParams]);
  const jiraUserId = Number(id);
  if (!Number.isInteger(jiraUserId)) notFound();

  const shell = await loadPersonPageShell(user, jiraUserId);
  if (!shell) notFound();
  const { cfg, target } = shell;

  // Same current-quarter default as Team (PRD §5), not a 7-day window: a person who
  // shipped all month read as idle here while Team showed them busy, and the
  // two pages disagreeing about the same human is worse than either default.
  const quarterStart = defaultStartDate();
  // An explicit range in the URL wins, so a link from Team or a digest lands on
  // the same window the sender was looking at.
  const start = ymdParam(query.start_date, quarterStart);
  const end = ymdParam(query.end_date, localDateStr(new Date()));

  // The switcher list is visibility-scoped, so it is attached by the BFF after
  // the shared person-page cache — SSR only needs this person for first paint.
  const people = [{ id: target.id, name: target.name }];

  return (
    <PersonPerformanceView
      jiraUserId={jiraUserId}
      name={target.name}
      people={people}
      githubLogin={shell.githubLogin}
      email={shell.email}
      division={shell.division}
      tribe={shell.tribe}
      squad={shell.squad}
      rosterMemberId={shell.rosterMemberId}
      jiraBrowseBase={cfg.jiraUrl}
      defaultStart={start < end ? start : end}
      defaultEnd={end}
    />
  );
}
