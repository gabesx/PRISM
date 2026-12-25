import { notFound } from "next/navigation";
import { prismPageUser } from "@/lib/prism/gate";
import { parseListParams } from "@/lib/prism/pulls/http";
import { listFacets, listPullRequests, type ListView } from "@/lib/prism/pulls/list";
import { listSavedViews } from "@/lib/prism/pulls/savedViews";
import { currentTime } from "@/lib/prism/time";
import PrList from "./PrList";

/** One of the four list pages: reads the signed-in person, lists only their granted repositories (see lib/prism/pulls/list.ts), renders. */
export default async function ViewPage({ view, searchParams }: { view: ListView; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await prismPageUser(); // the layout checks this too, but it does not re-run on a client-side navigation
  if (!user) notFound();
  const params = parseListParams(view, await searchParams);
  const [result, facets, saved] = await Promise.all([listPullRequests(user, params), listFacets(user), listSavedViews(user.id)]);
  return <PrList result={result} facets={facets} saved={saved} now={currentTime()} />;
}
