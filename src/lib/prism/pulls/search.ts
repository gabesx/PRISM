// The PRISM pull request search language: GitHub-style `operator:value` tokens plus free text. Parsing is pure and total: every input yields a
// ParsedQuery, and anything it does not understand (an unknown operator, a bad value, too many tokens) is reported in `errors` and IGNORED, never
// guessed at and never passed on. The result is a small structured filter; nothing here builds SQL, and nothing is taken from the text but the
// recognised values below.

export const SORTS = ["updated-desc", "updated-asc", "created-desc", "created-asc", "comments-desc", "comments-asc"] as const;
export type SortKey = (typeof SORTS)[number];
export type ReviewFilter = "approved" | "changes_requested" | "commented" | "none";
export type StateFilter = "open" | "closed" | "merged";

export type ParsedQuery = {
  text: string[];
  inTitleOnly: boolean;
  state: StateFilter | null;
  draft: boolean | null;
  authors: string[];
  assignees: string[];
  /** `done-by:` values: an executor name (account or free text), `@me`, or `none` (nobody set, the author counts) */
  executors: string[];
  reviewRequested: string[];
  labels: string[];
  repos: string[];
  review: ReviewFilter | null;
  sort: SortKey | null;
  errors: { token: string; message: string }[];
};

export const MAX_QUERY_LENGTH = 500;
const MAX_TOKENS = 20;
const MAX_VALUE = 100;
const LOGIN = /^(@me|[A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))$/i;
const REPO = /^[A-Za-z0-9_][\w.-]{0,99}(?:\/[A-Za-z0-9_][\w.-]{0,99})?$/; // a name never starts with a dot: no "." or ".." segments
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Split on whitespace, keeping `"quoted phrases"` (also after `operator:`) together. */
export function tokenize(q: string): string[] {
  return q.slice(0, MAX_QUERY_LENGTH).match(/(?:[^\s":]+:"[^"]*"|"[^"]*"|\S+)/g) ?? [];
}

const unquote = (v: string) => (v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v);

export function parseQuery(q: string): ParsedQuery {
  const out: ParsedQuery = { text: [], inTitleOnly: false, state: null, draft: null, authors: [], assignees: [], executors: [], reviewRequested: [], labels: [], repos: [], review: null, sort: null, errors: [] };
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
    if (neg) { bad("Excluding with - is not supported."); continue; }
    if (value === "" || value.length > MAX_VALUE || CONTROL.test(value)) { bad(`"${key}:" needs a value of up to ${MAX_VALUE} characters.`); continue; }
    const v = value.toLowerCase();
    switch (key.toLowerCase()) {
      case "is":
        if (v === "pr") break; // everything here is a pull request
        if (v === "open" || v === "closed" || v === "merged") out.state = v;
        else if (v === "draft") out.draft = true;
        else if (v === "ready") out.draft = false;
        else bad(`is:${value} is not supported (open, closed, merged, draft, ready, pr).`);
        break;
      case "state":
        if (v === "open" || v === "closed" || v === "merged") out.state = v;
        else bad(`state:${value} is not supported (open, closed, merged).`);
        break;
      case "author":
      case "assignee":
      case "review-requested": {
        if (!LOGIN.test(value)) { bad(`${key}: expects a GitHub login or @me.`); break; }
        const list = key.toLowerCase() === "author" ? out.authors : key.toLowerCase() === "assignee" ? out.assignees : out.reviewRequested;
        if (list.length < 10) list.push(value.toLowerCase());
        break;
      }
      case "done-by":
        if (out.executors.length < 10) out.executors.push(v);
        break;
      case "label":
        if (out.labels.length < 10) out.labels.push(value);
        break;
      case "repo":
        if (!REPO.test(value)) { bad("repo: expects a repository name or owner/name."); break; }
        if (out.repos.length < 10) out.repos.push(value.toLowerCase());
        break;
      case "review":
        if (v === "approved") out.review = "approved";
        else if (v === "changes_requested" || v === "changes-requested") out.review = "changes_requested";
        else if (v === "commented") out.review = "commented";
        else if (v === "none" || v === "required") out.review = "none";
        else bad(`review:${value} is not supported (approved, changes_requested, commented, none).`);
        break;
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
  if (value !== null && value !== "") keep.push(/\s/.test(value) ? `${key}:"${value}"` : `${key}:${value}`);
  return keep.join(" ");
}

/** The value of the first `key:` operator in the text, or "" (for pre-selecting the filter menus). */
export function operatorValue(q: string, key: string): string {
  const t = tokenize(q).find((x) => new RegExp(`^${key}:`, "i").test(x));
  return t ? unquote(t.slice(key.length + 1)) : "";
}
