import { prisma } from "@/lib/db";

// Can this server do its job right now: it answers, and it reaches its database. For the container's health check, which has no identity to show, so the
// answer is a bare yes or no. The result is shared for a few seconds: however often anyone asks, the database sees one small query at a time.

const REUSE_MS = 5_000;
const TIMEOUT_MS = 2_000;

let last: { at: number; result: Promise<boolean> } | null = null;

async function check(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), TIMEOUT_MS);
  });
  const query = prisma.$queryRaw`SELECT 1`.then(() => true, () => false);
  try {
    return await Promise.race([query, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function isAlive(now: number = Date.now()): Promise<boolean> {
  if (!last || now - last.at >= REUSE_MS) last = { at: now, result: check() };
  return last.result;
}
