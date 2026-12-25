import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The dev client is kept across reloads of db.ts, unless the generated client is older than the schema. */
const models = [...readFileSync("prisma/schema.prisma", "utf8").matchAll(/^model (\w+) \{/gm)].map((m) => m[1][0].toLowerCase() + m[1].slice(1));
const made: { $disconnect: () => Promise<void> }[] = [];
let delegates: string[] = models;
vi.mock("@prisma/client", () => ({
  PrismaClient: class {
    $disconnect = vi.fn(async () => undefined);
    constructor() {
      for (const m of delegates) (this as Record<string, unknown>)[m] = {};
      made.push(this);
    }
  },
}));
const load = async () => {
  vi.resetModules();
  return (await import("@/lib/db")).prisma;
};

describe("the Prisma client in development", () => {
  beforeEach(() => {
    const g = globalThis as { prisma?: unknown; syncPrisma?: unknown };
    delete g.prisma;
    delete g.syncPrisma;
    made.length = 0;
    delegates = models;
  });
  it("is reused when db.ts is evaluated again, while it has every model of schema.prisma", async () => {
    const first = await load();
    expect(await load()).toBe(first);
    expect(made).toHaveLength(1);
    expect(made[0].$disconnect).not.toHaveBeenCalled();
  });
  it("is replaced when it was generated before the newest model existed", async () => {
    delegates = models.filter((m) => m !== "prismDocEntry");
    const first = await load();
    delegates = models;
    expect(await load()).not.toBe(first);
    expect(made[0].$disconnect).toHaveBeenCalledOnce();
  });
});
