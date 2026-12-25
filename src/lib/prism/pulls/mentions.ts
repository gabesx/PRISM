// @mentions in dashboard comments. A mention is "@" followed by a person's exact account name (names can hold spaces, "@Emile Francois"). It is found on the
// SERVER, in the saved text, among people who can actually open the pull request: the client picker only types the name for you, it never decides who is
// notified, so nobody can be notified by a forged request and nobody can be notified without being named in the text.

export type Person = { id: number; name: string };
export type MentionSpan = { start: number; end: number; person: Person };

const WORD = /[\p{L}\p{N}_]/u;

/**
 * Every "@Name" in `text`, left to right, for the people given. Rules: case-insensitive; the "@" must not follow a letter, digit or "_" (so an email address
 * is not a mention); the name must not be followed by one either ("@Ann" is not "@Anna"); the longest name wins ("@Ann Lee" is Ann Lee, not Ann); a name two
 * people share is not mentionable (nobody is guessed); a name is matched at most once per position. The same person may appear in several spans.
 */
export function findMentions(text: string, people: readonly Person[]): MentionSpan[] {
  const byName = new Map<string, Person[]>();
  for (const p of people) {
    const key = p.name.trim().toLowerCase();
    if (key) byName.set(key, [...(byName.get(key) ?? []), p]);
  }
  const names = [...byName.entries()].filter(([, ps]) => ps.length === 1).map(([k, ps]) => ({ key: k, length: ps[0].name.trim().length, person: ps[0] })).sort((a, b) => b.length - a.length);
  if (names.length === 0) return [];
  const out: MentionSpan[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "@" || (i > 0 && WORD.test(text[i - 1]))) {
      i += 1;
      continue;
    }
    // Compared piece by piece in the original text: lower-casing can change a text's length ("İ"), so positions in a lower-cased copy would be off.
    const hit = names.find((n) => text.slice(i + 1, i + 1 + n.length).toLowerCase() === n.key && !(i + 1 + n.length < text.length && WORD.test(text[i + 1 + n.length])));
    if (hit) {
      const end = i + 1 + hit.length;
      out.push({ start: i, end, person: hit.person });
      i = end;
    } else i += 1;
  }
  return out;
}

/** The distinct people mentioned in `text`, in order of first mention. */
export function mentionedPeople(text: string, people: readonly Person[]): Person[] {
  const seen = new Set<number>();
  const out: Person[] = [];
  for (const s of findMentions(text, people)) {
    if (seen.has(s.person.id)) continue;
    seen.add(s.person.id);
    out.push(s.person);
  }
  return out;
}

/** The Markdown to show: each mention of one of `people` in bold, so it stands out. The text itself (including its case) is untouched. */
export function markMentions(text: string, people: readonly Person[]): string {
  const spans = findMentions(text, people);
  if (spans.length === 0) return text;
  let out = "";
  let at = 0;
  for (const s of spans) {
    out += `${text.slice(at, s.start)}**${text.slice(s.start, s.end)}**`;
    at = s.end;
  }
  return out + text.slice(at);
}

/** The "@query" being typed at the caret, for the picker: where it starts and what has been typed after the "@" (may be empty), or null. Spaces are allowed in the query (names have them) up to a limit. */
export function activeMention(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && WORD.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || /[\n\r@]/.test(query)) return null;
  return { start: at, query };
}

/** People whose name starts with the query (or, failing that, any word of it does), case-insensitive, shortest names first, at most `limit`. */
export function filterPeople(people: readonly Person[], query: string, limit = 6): Person[] {
  const q = query.trim().toLowerCase();
  const starts = people.filter((p) => p.name.toLowerCase().startsWith(q));
  const words = people.filter((p) => !starts.includes(p) && p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)));
  return [...starts, ...words].sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name)).slice(0, limit);
}
