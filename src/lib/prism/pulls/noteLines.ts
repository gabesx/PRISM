import type { DiffLine } from "./diff";
import type { NoteThread } from "./notes";

// Where a dashboard comment on a diff line goes. A comment is anchored to a file, a line number and a side: L is the OLD number of a removed line, R is the
// NEW number of an added or unchanged line. Never a guess: a comment whose line is not in the diff we hold (the file changed again, the diff is not shown) is
// listed under its file with the reason instead of being attached to a nearby line. The same goes for a comment written on an earlier commit: its line number may now be
// other code.

/** The key a diff line answers to: `L12` for a removed line (old number 12), `R7` for an added or unchanged line (new number 7); null for hunk and note rows. */
export function lineKey(l: DiffLine): string | null {
  if (l.kind === "del") return l.oldNo !== null ? `L${l.oldNo}` : null;
  if (l.kind === "add" || l.kind === "ctx") return l.newNo !== null ? `R${l.newNo}` : null;
  return null;
}

export type NotePlacement = { byKey: Map<string, NoteThread[]>; notPlaced: NoteThread[] };

/** Was this comment written on another commit than the one shown? (False when either commit is unknown.) */
export const onEarlierCommit = (t: Pick<NoteThread, "location">, headSha: string | null): boolean => !!t.location?.commitSha && headSha !== null && t.location.commitSha !== headSha;

/** Splits one file's comments into those that sit under a line of its diff (by key) and those that cannot be placed. Order within a line is the given order. */
export function placeNotes(lines: DiffLine[], threads: NoteThread[], headSha: string | null): NotePlacement {
  const present = new Set(lines.map(lineKey).filter((k): k is string => k !== null));
  const byKey = new Map<string, NoteThread[]>();
  const notPlaced: NoteThread[] = [];
  for (const t of threads) {
    const key = t.location ? `${t.location.side}${t.location.line}` : null;
    if (key && present.has(key) && !onEarlierCommit(t, headSha)) byKey.set(key, [...(byKey.get(key) ?? []), t]);
    else notPlaced.push(t);
  }
  return { byKey, notPlaced };
}
