import { describe, expect, it } from "vitest";
import type { GithubIdentity } from "../identity";
import type { ListView } from "./list";
import { buildWhere } from "./listWhere";
import { parseQuery } from "./search";

const linked: GithubIdentity = { status: "linked", login: "Me", loginKey: "me", githubUserId: BigInt(7) };
const unlinked: GithubIdentity = { status: "unlinked", reason: "not_linked" };
const build = (q: string, view: ListView = "all", identity: GithubIdentity | null = linked) => buildWhere({ query: parseQuery(q), view, identity, userId: 1, repoIds: [10, 11] });

describe("buildWhere", () => {
  it("always limits to the given repositories, with or without a search", () => {
    expect(build("").base).toEqual({ repositoryId: { in: [10, 11] } });
    for (const q of ["fix", "author:bob", "%"]) for (const w of [build(q).base, build(q).filters]) expect(w.repositoryId).toEqual({ in: [10, 11] });
    expect(buildWhere({ query: parseQuery(""), view: "all", identity: null, userId: 1, repoIds: [] }).base).toEqual({ repositoryId: { in: [] } });
  });
  it("searches for LIKE's own characters literally: they are escaped, not dropped", () => {
    const like = (q: string) => ((build(q).base.AND as { OR: { title: { contains: string } }[] }[])[0].OR[0].title.contains);
    expect(like("fix_login")).toBe("fix\\_login");
    expect(like("50%")).toBe("50\\%");
    expect(like("a\\b")).toBe("a\\\\b");
  });
  it("escapes whole-name filters too (a case-insensitive equals is an ILIKE), but not logins, which are compared exactly", () => {
    expect(JSON.stringify(build("label:needs_qa").base)).toContain(JSON.stringify("needs\\_qa"));
    expect(JSON.stringify(build("done-by:a%b").base)).toContain(JSON.stringify("a\\%b"));
    expect(build("author:jane_corp").base.AND).toEqual([{ OR: [{ authorKey: { in: ["jane_corp"] } }] }]);
  });
  it("keeps the view's own condition out of `filters`", () => {
    const w = build("label:bug", "review-requests");
    expect(w.base.AND).toHaveLength(2);
    expect(w.filters.AND).toHaveLength(1);
  });
  it("assignee: with a name looks at the dashboard executor by that name", () => {
    expect(JSON.stringify(build('assignee:"Jane Doe"').base)).toContain('"executor":{"is":{"person":{"OR":[{"name":{"equals":"jane doe"');
  });
  it("asks for a linked account where the answer would otherwise be a misleading nothing, but not for the Assigned view or assignee:@me", () => {
    expect(build("", "authored", unlinked).needsLink).toBe(true);
    expect(build("author:@me", "all", unlinked).needsLink).toBe(true);
    expect(build("", "assigned", unlinked).needsLink).toBe(false);
    expect(build("assignee:@me", "all", unlinked).needsLink).toBe(false);
    expect(build("", "authored").needsLink).toBe(false);
  });
});
