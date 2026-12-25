import type { Prisma, User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { readableRepositoryIds } from "../scope";
import { buildWhere } from "./listWhere";
import { parseQuery } from "./search";

// The pull requests of the quick switcher: a few matches for what was typed, open and closed alike. The text is taken literally (no `is:open` syntax):
// the list page is the place for a real search. Limited, like the list, to the repositories this person may read.

export type QuickPull = { id: number; number: number; title: string; repository: string; state: "open" | "closed" | "merged" };
export const QUICK_LIMIT = 8;
export const MAX_QUICK_QUERY = 100;

const SELECT = { id: true, number: true, title: true, state: true, repository: { select: { fullName: true } } } satisfies Prisma.PrismPullRequestSelect;
const NEWEST = [{ updatedAtSrc: "desc" as const }, { id: "desc" as const }];

export async function quickSearch(user: Pick<User, "id">, raw: string): Promise<QuickPull[]> {
  const text = raw.slice(0, MAX_QUICK_QUERY).replaceAll("\u0000", "").trim().split(/\s+/).filter(Boolean);
  if (text.length === 0) return [];
  const repoIds = await readableRepositoryIds(user.id);
  if (repoIds.length === 0) return [];
  const { base } = buildWhere({ query: { ...parseQuery(""), text }, view: "all", identity: null, userId: user.id, repoIds });
  // A number means that pull request first; without this, newer ones that merely mention the number would push it off the short list.
  const number = text.length === 1 ? /^#?(\d{1,9})$/.exec(text[0])?.[1] : undefined;
  const exact = number ? await prisma.prismPullRequest.findMany({ where: { repositoryId: { in: repoIds }, number: Number(number) }, orderBy: NEWEST, take: QUICK_LIMIT, select: SELECT }) : [];
  const rest = exact.length < QUICK_LIMIT ? await prisma.prismPullRequest.findMany({ where: { AND: [base, { id: { notIn: exact.map((r) => r.id) } }] }, orderBy: NEWEST, take: QUICK_LIMIT - exact.length, select: SELECT }) : [];
  return [...exact, ...rest].map((r) => ({ id: r.id, number: r.number, title: r.title, repository: r.repository.fullName, state: r.state as QuickPull["state"] }));
}
