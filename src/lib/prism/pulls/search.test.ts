import { describe, expect, it } from "vitest";
import { SEARCH_HELP, MAX_QUERY_LENGTH, operatorValue, parseQuery, tokenize, withOperator, withoutState } from "./search";

describe("parseQuery", () => {
  it("reads every supported operator", () => {
    const q = parseQuery('is:pr state:open author:Octo-Cat assignee:@me review-requested:bob label:"good first issue" repo:allofresh/wms review:approved sort:comments-desc in:title fix login');
    expect(q).toMatchObject({ state: "open", authors: ["octo-cat"], assignees: ["@me"], reviewRequested: ["bob"], labels: ["good first issue"], repos: ["allofresh/wms"], review: "approved", sort: "comments-desc", inTitleOnly: true, text: ["fix", "login"], errors: [] });
  });
  it("maps is:/state: values, review aliases and draft", () => {
    expect(parseQuery("is:merged").state).toBe("merged");
    expect(parseQuery("state:closed").state).toBe("closed");
    expect(parseQuery("is:draft").draft).toBe(true);
    expect(parseQuery("is:ready").draft).toBe(false);
    expect(parseQuery("review:changes-requested").review).toBe("changes_requested");
    expect(parseQuery("review:required").review).toBe("none");
    expect(parseQuery("review:none").review).toBe("none");
    expect(parseQuery("is:pr").errors).toEqual([]);
  });
  it("keeps quoted phrases together, as free text or after an operator", () => {
    expect(parseQuery('"two words" label:"a b"')).toMatchObject({ text: ["two words"], labels: ["a b"] });
    expect(tokenize('a "b c" d:"e f"')).toEqual(["a", '"b c"', 'd:"e f"']);
  });
  it("reports what it does not understand and ignores it: unknown operators, bad values, exclusion", () => {
    const q = parseQuery("frobnicate:yes is:weird state:maybe review:great sort:sideways in:body -sort:created-asc author:not valid! repo:../etc label: ");
    expect(q.errors.map((e) => e.token)).toEqual(expect.arrayContaining(["frobnicate:yes", "is:weird", "state:maybe", "review:great", "sort:sideways", "in:body", "-sort:created-asc", "repo:../etc", "label:"]));
    expect(q.state).toBeNull();
    expect(q.review).toBeNull();
    expect(q.sort).toBeNull();
    expect(q.labels).toEqual([]);
    expect(q.repos).toEqual([]);
    expect(q.errors.every((e) => e.message.length > 0)).toBe(true);
  });
  it("refuses logins that are not GitHub logins (so nothing odd reaches a query), but accepts @me and normal logins in any case", () => {
    for (const bad of ["author:-x", "author:x'--", "author:@someone", 'author:"x y"', "author:" + "a".repeat(40), "assignee:<script>", "review-requested:%"]) {
      const q = parseQuery(bad);
      expect(q.authors.concat(q.assignees, q.reviewRequested), bad).toEqual([]);
      expect(q.errors.length, bad).toBeGreaterThan(0);
    }
    for (const repo of ["repo:..", "repo:../x", "repo:a/..", "repo:./x", "repo:.hidden"]) expect(parseQuery(repo).repos, repo).toEqual([]);
    expect(parseQuery("repo:Allofresh/wms-backend repo:my.repo_1").repos).toEqual(["allofresh/wms-backend", "my.repo_1"]);
    expect(parseQuery("author:@ME").authors).toEqual(["@me"]);
    expect(parseQuery("author:Alice-1").authors).toEqual(["alice-1"]);
  });
  it("treats injection attempts as inert text: nothing is executed, nothing throws, and they only ever end up as plain strings", () => {
    for (const evil of [`'; DROP TABLE prism_pull_requests; --`, `" OR 1=1 --`, "${process.env.SECRET}", "{{7*7}}", "<img src=x onerror=alert(1)>", "\u0000\u0001", "a".repeat(5000), "\\", "%_%"]) {
      const q = parseQuery(evil);
      expect(() => JSON.stringify(q)).not.toThrow();
      expect(q.state).toBeNull();
      expect([...q.text, ...q.errors.map((e) => e.token)].join("").length).toBeLessThanOrEqual(MAX_QUERY_LENGTH + 200);
    }
    expect(parseQuery("label:\u0000x").errors.length).toBe(1);
  });
  it("bounds the work: query length, number of terms, values per operator, value length", () => {
    expect(parseQuery("x ".repeat(2000)).errors.some((e) => /limited to/.test(e.message))).toBe(true);
    const many = parseQuery(Array.from({ length: 40 }, (_, i) => `t${i}`).join(" "));
    expect(many.text).toHaveLength(20);
    expect(many.errors.some((e) => /At most 20/.test(e.message))).toBe(true);
    expect(parseQuery(Array.from({ length: 15 }, (_, i) => `author:u${i}`).join(" ")).authors.length).toBeLessThanOrEqual(10);
    expect(parseQuery(`label:${"x".repeat(101)}`).labels).toEqual([]);
  });
});

describe("withOperator / operatorValue", () => {
  it("replaces, adds and removes one operator while keeping the rest of the search", () => {
    expect(withOperator("is:pr author:bob fix", "author", "alice")).toBe("is:pr fix author:alice");
    expect(withOperator("fix", "label", "good first issue")).toBe('fix label:"good first issue"');
    expect(withOperator("fix label:bug", "label", null)).toBe("fix");
    expect(withOperator("", "review", "approved")).toBe("review:approved");
  });
  it("reads an operator's current value, unquoted", () => {
    expect(operatorValue('label:"a b" author:x', "label")).toBe("a b");
    expect(operatorValue("fix", "author")).toBe("");
  });
  it("done-by: takes names with spaces, @me and none, lowercased, and needs a value", () => {
    const q = parseQuery('done-by:"Contractor Kim" done-by:@me done-by:none done-by:');
    expect(q.executors).toEqual(["contractor kim", "@me", "none"]);
    expect(q.errors).toHaveLength(1);
  });
});

describe("values the filter menus can produce are values the search accepts", () => {
  it("accepts the logins of enterprise-managed accounts, which contain an underscore", () => {
    expect(parseQuery("author:jane_corp assignee:jane_corp review-requested:jane_corp")).toMatchObject({ authors: ["jane_corp"], assignees: ["jane_corp"], reviewRequested: ["jane_corp"], errors: [] });
  });
  it("accepts an executor's name after assignee:, but not after author:", () => {
    expect(parseQuery('assignee:"Jane Doe"')).toMatchObject({ assignees: ["jane doe"], errors: [] });
    expect(parseQuery('author:"Jane Doe"').errors).toHaveLength(1);
  });
  it("accepts an executor name of the longest length one can have (120), and no longer", () => {
    expect(parseQuery(withOperator("", "done-by", "a".repeat(120))).executors).toEqual(["a".repeat(120)]);
    expect(parseQuery(withOperator("", "done-by", "a".repeat(121))).errors).toHaveLength(1);
  });
  it("round-trips a value with quotes, backslashes and spaces through the search text", () => {
    for (const v of ['say "hi" now', '"quoted"', 'a"b', "back\\slash here", 'end\\"', "type: bug"]) {
      const q = withOperator("fix", "label", v);
      expect(parseQuery(q), v).toMatchObject({ labels: [v], text: ["fix"], errors: [] });
      expect(operatorValue(q, "label"), v).toBe(v);
      expect(withOperator(q, "label", null), v).toBe("fix");
    }
  });
});

describe("withoutState", () => {
  it("drops the open / closed / merged choice only", () => {
    expect(withoutState('is:pr state:closed is:MERGED is:draft label:"state:open" fix')).toBe('is:pr is:draft label:"state:open" fix');
    expect(withoutState("fix")).toBe("fix");
  });
});

describe("dates, exclusions and the syntax help", () => {
  const range = (q: string) => parseQuery(q).dates.map((d) => [d.field, d.from?.toISOString().slice(0, 10) ?? null, d.before?.toISOString().slice(0, 10) ?? null]);
  it("reads dates as whole UTC days", () => {
    expect(range("created:2026-01-31")).toEqual([["created", "2026-01-31", "2026-02-01"]]);
    expect(range("updated:>=2026-01-31 closed:>2026-01-31")).toEqual([["updated", "2026-01-31", null], ["closed", "2026-02-01", null]]);
    expect(range("merged:<2026-01-31 merged:<=2026-01-31")).toEqual([["merged", null, "2026-01-31"], ["merged", null, "2026-02-01"]]);
    expect(range("created:2026-01-01..2026-01-31 created:*..2026-01-31 created:2026-01-01..*")).toEqual([["created", "2026-01-01", "2026-02-01"], ["created", null, "2026-02-01"], ["created", "2026-01-01", null]]);
  });
  it("reports dates that do not exist or make no sense, and does not filter by them", () => {
    for (const q of ["created:2026-02-30", "created:yesterday", "created:2026-13-01", "created:*..*", "created:2026-02-01..2026-01-01", "created:>=", "created:>2026-1-1"]) {
      expect(parseQuery(q).errors, q).toHaveLength(1);
      expect(range(q), q).toEqual([]);
    }
  });
  it("- excludes people, labels, repositories, branches, milestones, reviews, checks and drafts", () => {
    const q = parseQuery("-author:bob -label:bug -repo:alpha -base:main -head:x -milestone:none -review:approved -checks:failure -reviewed-by:eve -is:draft");
    expect(q.errors).toEqual([]);
    expect(q.not).toMatchObject({ authors: ["bob"], labels: ["bug"], repos: ["alpha"], bases: ["main"], heads: ["x"], milestones: ["none"], checks: ["failure"], reviewedBy: ["eve"] });
    expect(q.notReviews).toEqual(["approved"]);
    expect(q.draft).toBe(false);
    expect([q.authors, q.labels, q.repos]).toEqual([[], [], []]);
  });
  it("refuses exclusions that have no meaning instead of ignoring the minus", () => {
    for (const t of ["-is:open", "-state:open", "-created:2026-01-01", "-in:title", "-has:unresolved-comments", "-is:unseen"]) expect(parseQuery(t).errors.map((e) => e.token), t).toEqual([t]);
  });
  it("every example of the help is understood", () => {
    for (const h of SEARCH_HELP) expect(parseQuery(h.example).errors, h.example).toEqual([]);
  });
});
