// The PRISM pull request search language: GitHub-style `operator:value` tokens plus free text. Parsing is pure and total: every input yields a
// ParsedQuery, and anything it does not understand (an unknown operator, a bad value, too many tokens) is reported in `errors` and IGNORED, never
// guessed at and never passed on. The result is a small structured filter; nothing here builds SQL, and nothing is taken from the text but the
// recognised values below.

export const SORTS = ["updated-desc", "updated-asc", "created-desc", "created-asc", "comments-desc", "comments-asc"] as const;
export type SortKey = (typeof SORTS)[number];
export type ReviewFilter = "approved" | "changes_requested" | "commented" | "none";
export type StateFilter = "open" | "closed" | "merged";

export type CheckFilter = "success" | "failure" | "pending" | "none";
export const DATE_FIELDS = ["created", "updated", "closed", "merged"] as const;
export type DateField = (typeof DATE_FIELDS)[number];
/** Whole UTC days as a half-open range: `from` is included, `before` is not. At least one is set. */
export type DateRange = { field: DateField; from: Date | null; before: Date | null };

/** The operators that may be repeated (any of the values matches) and excluded with `-` (none of them may match). */
export type Terms = {
  authors: string[];
  assignees: string[];
  /** `done-by:` values: an executor name (account or free text), `@me`, or `none` (nobody set, the author counts) */
  executors: string[];
  reviewRequested: string[];
  reviewedBy: string[];
  labels: string[];
  repos: string[];
  /** branch names; one ending in `*` matches every branch that starts with the rest */
  bases: string[];
  heads: string[];
  /** milestone titles, or `none` */
  milestones: string[];
  checks: CheckFilter[];
};

export type ParsedQuery = Terms & {
  text: string[];
  inTitleOnly: boolean;
  state: StateFilter | null;
  draft: boolean | null;
  review: ReviewFilter | null;
  notReviews: ReviewFilter[];
  not: Terms;
  dates: DateRange[];
  /** changed since the person last opened it */
  unseen: boolean;
  /** has a dashboard comment thread nobody has resolved */
  unresolved: boolean;
  sort: SortKey | null;
  errors: { token: string; message: string }[];
};

export const MAX_QUERY_LENGTH = 500;
const MAX_TOKENS = 20;
const MAX_VALUE = 100;
const MAX_NAME = 120; // an executor's name can be longer than any other value
const LOGIN = /^(@me|[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38}))$/i; // "_" appears in the logins of enterprise-managed accounts (name_company)
const NAME = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._'()-]*$/u; // `assignee:` also takes a dashboard executor's name
const REPO = /^[A-Za-z0-9_][\w.-]{0,99}(?:\/[A-Za-z0-9_][\w.-]{0,99})?$/; // a name never starts with a dot: no "." or ".." segments
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Split on whitespace, keeping `"quoted phrases"` (also after `operator:`) together. Inside quotes, `\"` is a quote and `\\` a backslash. */
export function tokenize(q: string): string[] {
  return q.slice(0, MAX_QUERY_LENGTH).match(/(?:[^\s":]+:"(?:\\.|[^"\\])*"|"(?:\\.|[^"\\])*"|\S+)/g) ?? [];
}

const unquote = (v: string) => (v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1).replace(/\\(["\\])/g, "$1") : v);
const quote = (v: string) => (/[\s"]/.test(v) ? `"${v.replace(/["\\]/g, "\\$&")}"` : v);

const noTerms = (): Terms => ({ authors: [], assignees: [], executors: [], reviewRequested: [], reviewedBy: [], labels: [], repos: [], bases: [], heads: [], milestones: [], checks: [] });

const DAY_MS = 86_400_000;
/** `2026-01-31` as the start of that UTC day; null for anything that is not a real date. */
function day(v: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().startsWith(v) ? d : null;
}
/** GitHub's date forms: `2026-01-31`, `>=`, `>`, `<=`, `<`, and `from..to` (both included; `*` leaves an end open). */
function dateRange(field: DateField, v: string): DateRange | null {
  const next = (d: Date) => new Date(d.getTime() + DAY_MS);
  const range = /^(\*|[\d-]+)\.\.(\*|[\d-]+)$/.exec(v);
  if (range) {
    const from = range[1] === "*" ? null : day(range[1]);
    const to = range[2] === "*" ? null : day(range[2]);
    if ((from === null && range[1] !== "*") || (to === null && range[2] !== "*") || (!from && !to) || (from && to && from > to)) return null;
    return { field, from, before: to && next(to) };
  }
  const m = /^(>=|<=|>|<|)([\d-]+)$/.exec(v);
  const d = m && day(m[2]);
  if (!d) return null;
  if (m[1] === ">=") return { field, from: d, before: null };
  if (m[1] === ">") return { field, from: next(d), before: null };
  if (m[1] === "<") return { field, from: null, before: d };
  return { field, from: m[1] === "<=" ? null : d, before: next(d) };
}

const REVIEW_VALUES: Record<string, ReviewFilter> = { approved: "approved", changes_requested: "changes_requested", "changes-requested": "changes_requested", commented: "commented", none: "none", required: "none" };
const CHECK_VALUES: Record<string, CheckFilter> = { success: "success", passed: "success", failure: "failure", failed: "failure", pending: "pending", running: "pending", none: "none" };

export function parseQuery(q: string): ParsedQuery {
  const out: ParsedQuery = { text: [], inTitleOnly: false, state: null, draft: null, ...noTerms(), review: null, notReviews: [], not: noTerms(), dates: [], unseen: false, unresolved: false, sort: null, errors: [] };
  if (q.length > MAX_QUERY_LENGTH) out.errors.push({ token: "", message: `The search is limited to ${MAX_QUERY_LENGTH} characters; the rest was ignored.` });
  const tokens = tokenize(q);
  if (tokens.length > MAX_TOKENS) out.errors.push({ token: "", message: `At most ${MAX_TOKENS} search terms are used; the rest were ignored.` });
  for (const raw of tokens.slice(0, MAX_TOKENS)) {
    const m = /^(-?)([A-Za-z][A-Za-z-]*):(.*)$/.exec(raw);
    if (!m) {
      const t = unquote(raw).trim();
      if (t && !CONTROL.test(t)) out.text.push(t.slice(0, MAX_VALUE));
      continue;
    }
    const [, neg, key, rest] = m;
    const value = unquote(rest).trim();
    const bad = (message: string) => out.errors.push({ token: raw.slice(0, 120), message });
    const terms: Terms = neg ? out.not : out;
    const add = <T,>(list: T[], v: T) => { if (list.length < 10) list.push(v); };
    if (neg && /^(state|sort|in|has|created|updated|closed|merged)$/i.test(key)) { bad(`"${key}:" cannot be excluded with -.`); continue; }
    const max = key.toLowerCase() === "done-by" ? MAX_NAME : MAX_VALUE;
    if (value === "" || value.length > max || CONTROL.test(value)) { bad(`"${key}:" needs a value of up to ${max} characters.`); continue; }
    const v = value.toLowerCase();
    switch (key.toLowerCase()) {
      case "is":
        if (neg) {
          if (v === "draft" || v === "ready") out.draft = v === "ready";
          else bad("Only is:draft and is:ready can be excluded with -.");
          break;
        }
        if (v === "pr") break; // everything here is a pull request
        if (v === "open" || v === "closed" || v === "merged") out.state = v;
        else if (v === "draft") out.draft = true;
        else if (v === "ready") out.draft = false;
        else if (v === "unseen") out.unseen = true;
        else bad(`is:${value} is not supported (open, closed, merged, draft, ready, unseen, pr).`);
        break;
      case "state":
        if (v === "open" || v === "closed" || v === "merged") out.state = v;
        else bad(`state:${value} is not supported (open, closed, merged).`);
        break;
      case "has":
        if (v === "unresolved-comments") out.unresolved = true;
        else bad(`has:${value} is not supported (unresolved-comments).`);
        break;
      case "author":
      case "assignee":
      case "review-requested":
      case "reviewed-by": {
        const k = key.toLowerCase();
        const byName = k === "assignee";
        if (!LOGIN.test(value) && !(byName && value.includes(" ") && NAME.test(value))) { bad(`${key}: expects a GitHub login${byName ? ", an executor's name" : ""} or @me.`); break; }
        add(k === "author" ? terms.authors : k === "assignee" ? terms.assignees : k === "reviewed-by" ? terms.reviewedBy : terms.reviewRequested, v);
        break;
      }
      case "done-by":
        add(terms.executors, v);
        break;
      case "label":
        add(terms.labels, value);
        break;
      case "base":
        add(terms.bases, value);
        break;
      case "head":
        add(terms.heads, value);
        break;
      case "milestone":
        add(terms.milestones, value);
        break;
      case "repo":
        if (!REPO.test(value)) { bad("repo: expects a repository name or owner/name."); break; }
        add(terms.repos, v);
        break;
      case "review": {
        const review = Object.prototype.hasOwnProperty.call(REVIEW_VALUES, v) ? REVIEW_VALUES[v] : null;
        if (!review) bad(`review:${value} is not supported (approved, changes_requested, commented, none).`);
        else if (neg) add(out.notReviews, review);
        else out.review = review;
        break;
      }
      case "checks": {
        const check = Object.prototype.hasOwnProperty.call(CHECK_VALUES, v) ? CHECK_VALUES[v] : null;
        if (!check) bad(`checks:${value} is not supported (success, failure, pending, none).`);
        else add(terms.checks, check);
        break;
      }
      case "created":
      case "updated":
      case "closed":
      case "merged": {
        const range = dateRange(key.toLowerCase() as DateField, value);
        if (!range) bad(`${key}: expects a date such as 2026-01-31, >=2026-01-31, <2026-01-31 or 2026-01-01..2026-01-31.`);
        else add(out.dates, range);
        break;
      }
      case "sort":
        if ((SORTS as readonly string[]).includes(v)) out.sort = v as SortKey;
        else bad(`sort:${value} is not supported (${SORTS.join(", ")}).`);
        break;
      case "in":
        if (v === "title") out.inTitleOnly = true;
        else bad(`in:${value} is not supported (title).`);
        break;
      default:
        bad(`"${key}:" is not a supported search operator.`);
    }
  }
  return out;
}

/** The query text with one operator replaced (or removed when `value` is null): how the filter menus edit the search box. */
export function withOperator(q: string, key: string, value: string | null): string {
  const keep = tokenize(q).filter((t) => !new RegExp(`^${key}:`, "i").test(t));
  if (value !== null && value !== "") keep.push(`${key}:${quote(value)}`);
  return keep.join(" ");
}

/** The value of the first `key:` operator in the text, or "" (for pre-selecting the filter menus). */
export function operatorValue(q: string, key: string): string {
  const t = tokenize(q).find((x) => new RegExp(`^${key}:`, "i").test(x));
  return t ? unquote(t.slice(key.length + 1)) : "";
}

/** The query text without its open / closed / merged choice, for the Open and Closed tabs: an explicit state in the search would win over the tab. */
export const withoutState = (q: string): string => tokenize(q).filter((t) => !/^(is|state):"?(open|closed|merged)"?$/i.test(t)).join(" ");

/** The in-app syntax help: every operator above, with an example that works. */
export const SEARCH_HELP: readonly { example: string; meaning: string }[] = [
  { example: 'login "error page"', meaning: "Words in the title, author or branch, or a number (#12). Quotes keep words together; in:title looks at titles only." },
  { example: "is:open", meaning: "Also is:closed, is:merged, is:draft and is:ready (not a draft)." },
  { example: "is:unseen", meaning: "Changed since you last opened it." },
  { example: "has:unresolved-comments", meaning: "Has a dashboard comment thread that is not resolved." },
  { example: "author:@me", meaning: "Who opened it: a GitHub login, or @me for yourself." },
  { example: 'done-by:"Full Name"', meaning: "Who did the work, as set in the dashboard. @me, or none when nobody is set." },
  { example: "assignee:octocat", meaning: "GitHub assignee or the person who did it." },
  { example: "review-requested:@me", meaning: "Whose review is asked for." },
  { example: "reviewed-by:octocat", meaning: "Who has submitted a review." },
  { example: "review:approved", meaning: "Also changes_requested, commented and none." },
  { example: "checks:failure", meaning: "Also success, pending and none." },
  { example: "label:bug", meaning: "Repeat it to match any of several labels." },
  { example: "repo:name", meaning: "A repository name, or owner/name." },
  { example: "base:main head:feature/*", meaning: "The target and source branch. An ending * matches any ending." },
  { example: 'milestone:"Version 2"', meaning: "A milestone title, or none." },
  { example: "created:>=2026-01-31", meaning: "Also updated, closed and merged, with >, <, <= or 2026-01-01..2026-01-31. Days are in UTC." },
  { example: "-label:bug", meaning: "A minus sign excludes. It works with people, labels, repositories, branches, milestones, reviews, checks and drafts." },
  { example: "sort:created-asc", meaning: `Also ${SORTS.filter((x) => x !== "created-asc").join(", ")}.` },
];
