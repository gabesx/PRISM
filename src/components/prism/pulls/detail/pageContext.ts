import { cache } from "react";
import { notFound } from "next/navigation";
import { parseId, prismPageUser } from "@/lib/prism/gate";
import { loadPullRequest as loadPullRequestUncached } from "@/lib/prism/pulls/detail";
import { currentTime } from "../format";

// One load per request: a page's generateMetadata (the tab title) and the page itself both ask for the same pull request.
const loadPullRequest = cache(loadPullRequestUncached);

type Search = Record<string, string | string[] | undefined>;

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
