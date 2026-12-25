import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { parseId, prismPageUser } from "@/lib/prism/gate";
import { loadPullRequest } from "@/lib/prism/pulls/detail";
import { currentTime } from "@/lib/prism/time";

type Search = Record<string, string | string[] | undefined>;
export type PageProps = { params: Promise<{ id: string }>; searchParams: Promise<Search> };

/**
 * What every pull request page starts with: the signed-in person (who must still hold prism_access while PRISM is on: the layout's check is not re-run on
 * client-side navigation, so it is repeated here), the id from the address (validated), the navigation context (`from`, only ever one of
 * four known values downstream) and the pull request, loaded THROUGH the grant check. A pull request the person may not open is `notFound()`: the same
 * page as one that does not exist.
 */
export async function pageContext(params: Promise<{ id: string }>, searchParams: Promise<Search>) {
  const [{ id: rawId }, sp, user] = await Promise.all([params, searchParams, prismPageUser()]);
  const id = parseId(rawId);
  if (!user || id === null) notFound();
  const pr = await loadPullRequest(user.id, id);
  if (!pr) notFound();
  const from = typeof sp.from === "string" ? sp.from : null;
  return { user, id, pr, from, now: currentTime() };
}

/** A page's generateMetadata: the tab title names the pull request and the tab. loadPullRequest is cached per request, so the page's own load is the same one. */
export const tabMetadata = (tab: string) => async ({ params, searchParams }: PageProps): Promise<Metadata> => {
  const { pr } = await pageContext(params, searchParams);
  return { title: `${tab} · #${pr.number} ${pr.title}` };
};
