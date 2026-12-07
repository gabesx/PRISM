// A small in-process cache with a time limit and a size limit, for data fetched on demand from GitHub (commit lists, diffs).
//
// SECURITY RULE: a value is only ever served from here AFTER the caller has checked, from the database, that this person holds an active grant on the
// repository the value belongs to (see lib/prism/pulls/detail.ts: authorize first, then look in the cache). The key names the repository, pull request and
// head commit, never the person, because the content is the same for everyone allowed to see it; the grant check is what keeps it from anyone else.
// Nothing here is persisted or sent to a browser cache (responses are private, no-store).

export class TtlCache<T> {
  private readonly map = new Map<string, { value: T; expiresAt: number }>();
  constructor(private readonly opts: { ttlMs: number; max: number; now?: () => number }) {}
  private now() {
    return (this.opts.now ?? Date.now)();
  }
  get(key: string): T | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= this.now()) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key); // refresh recency
    this.map.set(key, hit);
    return hit.value;
  }
  set(key: string, value: T): void {
    this.map.delete(key);
    this.map.set(key, { value, expiresAt: this.now() + this.opts.ttlMs });
    while (this.map.size > this.opts.max) this.map.delete(this.map.keys().next().value as string);
  }
  clear(): void {
    this.map.clear();
  }
  get size(): number {
    return this.map.size;
  }
}
