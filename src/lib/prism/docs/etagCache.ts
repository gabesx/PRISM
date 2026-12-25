import { TtlCache } from "../cache";

// What GitHub answered to ONE person, kept so that the same question can be asked conditionally (If-None-Match). It is never an answer by itself: GitHub is
// asked every time, with that person's current token, and a kept body is used only when GitHub replies 304 to it. So someone who lost access gets
// GitHub's 401 or 404 as before. Every key starts with the person's GitHub user id, so nobody's entries are even looked at for someone else.

export type Held = { etag: string; body: string };
const cache = new TtlCache<Held>({ ttlMs: 30 * 60_000, max: 5_000, maxBytes: 64_000_000, sizeOf: (h) => h.body.length * 2 + 200 });
let generation = 0;

const keyOf = (person: string, accept: string, path: string) => `${person}:${accept}:${path}`;
export const held = (person: string, accept: string, path: string): Held | undefined => cache.get(keyOf(person, accept, path));

/** Taken before a request; `hold` keeps nothing when anybody was forgotten since, so an answer still on its way cannot outlive a disconnect. */
export const currentGeneration = () => generation;
export function hold(person: string, accept: string, path: string, value: Held, asked: number): void {
  if (asked === generation) cache.set(keyOf(person, accept, path), value);
}
/** Drop everything kept for one GitHub account (they disconnected, or their connection ended). */
export function forgetPerson(githubUserId: bigint | string): void {
  generation++;
  cache.deleteWhere(`${githubUserId}:`);
}
export const heldCount = () => cache.size;
