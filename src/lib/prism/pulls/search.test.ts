import { describe, expect, it } from "vitest";
import { MAX_QUERY_LENGTH, operatorValue, parseQuery, tokenize, withOperator } from "./search";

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
    const q = parseQuery("frobnicate:yes is:weird state:maybe review:great sort:sideways in:body -label:bug author:not valid! repo:../etc label: ");
    expect(q.errors.map((e) => e.token)).toEqual(expect.arrayContaining(["frobnicate:yes", "is:weird", "state:maybe", "review:great", "sort:sideways", "in:body", "-label:bug", "repo:../etc", "label:"]));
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
