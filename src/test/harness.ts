/**
 * Test doubles for the two things every route touches: the session cookie
 * (`next/headers`) and the database (`@/lib/db`).
 *
 * `vi.mock` is hoisted, so a test file must still declare the mock itself —
 * these factories only supply the implementation. The canonical shape is:
 *
 *   const jar = createCookieJar();
 *   vi.mock("next/headers", () => ({ cookies: async () => jar.api }));
 *
 *   const db = createPrismaMock();
 *   vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
 *
 * `syncDb` is the background-job client (see db.ts). It is a separate pool at
 * runtime, but one mock stands in for both — a test asserting on queries does
 * not care which pool issued them.
 *
 * Both must be declared before importing the module under test.
 */

type CookieRecord = { name: string; value: string };

export function createCookieJar() {
  const store = new Map<string, string>();
  return {
    store,
    api: {
      get: (name: string): CookieRecord | undefined =>
        store.has(name) ? { name, value: store.get(name)! } : undefined,
      set: (name: string, value: string) => void store.set(name, value),
      delete: (name: string) => void store.delete(name),
    },
  };
}

/**
 * A prisma stand-in that answers any `model.method(...)` call. Responses are
 * registered per "model.method" key; anything unregistered throws by name
 * rather than returning undefined, so a route reaching for a table the test
 * did not anticipate fails loudly instead of silently producing an empty page.
 *
 * A registered response may be a function of the call arguments, for the
 * common case of one model method serving two different queries in a route.
 */
export function createPrismaMock(initial: Record<string, unknown> = {}) {
  // Built-in stand-in for an empty settings table, so a test that does not care about it keeps working. A test may still register its own response
  // for this key; that wins.
  const defaults: Record<string, unknown> = {
    "setting.findMany": [],
  };
  const base: Record<string, unknown> = { ...defaults, ...initial };
  const responses = new Map<string, unknown>(Object.entries(base));
  const calls: Array<{ key: string; args: unknown[] }> = [];

  const on = (key: string, value: unknown) => {
    responses.set(key, value);
  };

  const answer = (key: string, args: unknown[]) => {
    const registered = responses.get(key);
    return typeof registered === "function"
      ? (registered as (...a: unknown[]) => unknown)(...args)
      : registered;
  };

  const handlerFor = (model: string) =>
    new Proxy(
      {},
      {
        get: (_t, method: string) =>
          (...args: unknown[]) => {
            const key = `${model}.${method}`;
            calls.push({ key, args });
            if (!responses.has(key)) {
              throw new Error(
                `prisma mock: no response registered for ${key}. ` +
                  `Register one with on("${key}", …).`
              );
            }
            return Promise.resolve(answer(key, args));
          },
      }
    );

  const prisma = new Proxy(
    {},
    {
      get: (_t, model: string) => {
        // $queryRaw / $transaction are called directly on the client.
        if (model.startsWith("$")) {
          return (...args: unknown[]) => {
            // An interactive transaction: run the callback against this same client, as Prisma hands it a transaction client.
            if (model === "$transaction" && typeof args[0] === "function") {
              calls.push({ key: model, args: [] });
              return Promise.resolve((args[0] as (tx: unknown) => unknown)(prisma));
            }
            // The per-person advisory lock (withPersonLock): recorded as "$personLock" so a test can assert it comes first.
            if (model === "$executeRaw" && Array.isArray(args[0]) && (args[0] as string[]).join("").includes("pg_advisory_xact_lock")) {
              calls.push({ key: "$personLock", args: args.slice(1) });
              return Promise.resolve(0);
            }
            calls.push({ key: model, args });
            if (!responses.has(model)) {
              throw new Error(`prisma mock: no response registered for ${model}.`);
            }
            return Promise.resolve(answer(model, args));
          };
        }
        return handlerFor(model);
      },
    }
  );

  return {
    prisma,
    on,
    calls,
    /** Keys of every call made, in order — for asserting a query was skipped. */
    callKeys: () => calls.map((c) => c.key),
    reset: () => {
      calls.length = 0;
      responses.clear();
      for (const [k, v] of Object.entries(base)) responses.set(k, v);
    },
  };
}
