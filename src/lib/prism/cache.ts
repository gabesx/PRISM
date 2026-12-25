// A small in-process cache with a time limit and a size limit, for data fetched on demand from GitHub (commit lists, diffs).
//
// SECURITY RULE: a value is only ever served from here AFTER the caller has checked, from the database, that this person holds an active grant on the
// repository the value belongs to (see lib/prism/pulls/detail.ts: authorize first, then look in the cache). The key names the repository, pull request and
// head commit, never the person, because the content is the same for everyone allowed to see it; the grant check is what keeps it from anyone else.
// Nothing here is persisted or sent to a browser cache (responses are private, no-store).

export class TtlCache<T> {
  private readonly map = new Map<string, { value: T; expiresAt: number; size: number }>();
  private bytes = 0;
  /** `maxBytes` with `sizeOf` also bounds the total size: a value larger than the whole budget is not kept, and the least recently used go first. */
  constructor(private readonly opts: { ttlMs: number; max: number; maxBytes?: number; sizeOf?: (value: T) => number; now?: () => number }) {}
  private now() {
    return (this.opts.now ?? Date.now)();
  }
  get(key: string): T | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= this.now()) {
      this.drop(key);
      return undefined;
    }
    this.map.delete(key); // refresh recency
    this.map.set(key, hit);
    return hit.value;
  }
  set(key: string, value: T): void {
    this.drop(key);
    const limit = this.opts.maxBytes ?? Number.POSITIVE_INFINITY;
    const size = this.opts.sizeOf?.(value) ?? 0;
    if (size > limit) return;
    this.map.set(key, { value, expiresAt: this.now() + this.opts.ttlMs, size });
    this.bytes += size;
    while (this.map.size > this.opts.max || this.bytes > limit) this.drop(this.map.keys().next().value as string);
  }
  private drop(key: string): void {
    this.bytes -= this.map.get(key)?.size ?? 0;
    this.map.delete(key);
  }
  /** Forget every entry whose key starts with `prefix` (everything held for one person, say). */
  deleteWhere(prefix: string): void {
    for (const key of [...this.map.keys()]) if (key.startsWith(prefix)) this.drop(key);
  }
  clear(): void {
    this.map.clear();
    this.bytes = 0;
  }
  get size(): number {
    return this.map.size;
  }
}
