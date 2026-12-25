import { PrismaClient } from "@prisma/client";
import { REQUEST_POOL_SIZE, SYNC_POOL_SIZE, withConnectionLimit } from "./dbPool";

type Clients = { prisma?: PrismaClient; syncPrisma?: PrismaClient };
const globalForPrisma = globalThis as unknown as Clients;

function createPrisma(connectionLimit: number): PrismaClient {
  const url = withConnectionLimit(process.env.DATABASE_URL, connectionLimit);
  // No DATABASE_URL (tests, tooling) — let PrismaClient read the environment
  // itself and fail with its own message rather than one we invented.
  return url ? new PrismaClient({ datasourceUrl: url }) : new PrismaClient();
}

/** Dev HMR keeps the first PrismaClient on globalThis. After `prisma generate`
 *  adds models, that singleton is missing the new delegates until a restart.
 *  Check the most recently added model: change the name below with every
 *  migration that adds one. db.test.ts fails if it is not in schema.prisma. */
function clientMissingGeneratedModels(client: PrismaClient): boolean {
  return typeof (client as { prismDocEntry?: unknown }).prismDocEntry === "undefined";
}

function reuse(key: keyof Clients): PrismaClient | undefined {
  const cached = globalForPrisma[key];
  if (process.env.NODE_ENV !== "production" && cached && clientMissingGeneratedModels(cached)) {
    void cached.$disconnect();
    globalForPrisma[key] = undefined;
    return undefined;
  }
  return cached;
}

function remember(key: keyof Clients, client: PrismaClient): PrismaClient {
  if (process.env.NODE_ENV !== "production") globalForPrisma[key] = client;
  return client;
}

/**
 * The client every request handler uses. Always DATABASE_URL (transaction
 * pooler); DIRECT_URL is migrate-only.
 *
 * Its pool is the operator's `connection_limit` minus the background-job
 * reserve below — the total the app opens is unchanged, it is just divided so
 * the two kinds of work cannot take each other's connections.
 */
export const prisma = reuse("prisma") ?? remember("prisma", createPrisma(REQUEST_POOL_SIZE));

/**
 * The client every sync, backfill and other bulk job uses.
 *
 * It exists so a long batch of writes can never starve a page render: the two
 * draw from separate pools, so no fan-out width — and no number of bulk jobs
 * running at once — can take a connection request traffic needs. Built on
 * first use, not at import, so a serverless instance that only ever serves
 * requests never opens a second pool.
 *
 * On a budget too small to divide (see partitionDbPool) this is the request
 * client, and mapPooled's per-job cap is the only guard.
 */
let syncClient: PrismaClient | undefined;

export function syncDb(): PrismaClient {
  if (SYNC_POOL_SIZE === 0) return prisma;
  // Module-level, not just globalThis: this is a function, so in production —
  // where the HMR cache below is deliberately skipped — the local is what keeps
  // it a singleton instead of opening a fresh pool on every call.
  if (process.env.NODE_ENV !== "production" && syncClient && clientMissingGeneratedModels(syncClient)) {
    void syncClient.$disconnect();
    syncClient = undefined;
    globalForPrisma.syncPrisma = undefined;
  }
  syncClient ??= reuse("syncPrisma") ?? remember("syncPrisma", createPrisma(SYNC_POOL_SIZE));
  return syncClient;
}
