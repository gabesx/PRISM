import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { DELIVERY_RETENTION_DAYS, LEASE_MS, MAX_DELIVERY_ATTEMPTS, type AcceptedEvent } from "./constants";
import type { MinimalPayload } from "./webhook";

// The durable webhook inbox. Intake writes a row and commits BEFORE the request is acknowledged (see the webhook route); processing is a
// separate, leased step:
//
//   received --claim--> processing --complete--> done
//                           |  \--fail (attempts left)--> received      (retried on a later tick)
//                           |  \--fail (no attempts left)--> failed     (kept for a person to look at)
//                           \-- lease expires (worker died) --> claimable again by anyone, or failed if no attempts are left
//
// A claim is one UPDATE ... FOR UPDATE SKIP LOCKED, so two workers (the in-process ticker, the cron call, another instance) can never hold the
// same delivery. Completing or failing is conditional on the lease token, so a worker that lost its lease writes nothing.

export type RecordInput = {
  deliveryId: string;
  event: AcceptedEvent;
  action: string | null;
  installationGithubId: string | null;
  payload: MinimalPayload;
  payloadSha256: string;
};

/** Persist an accepted delivery. `duplicate` = this delivery id is already stored (a redelivery or replay): nothing is written twice. */
export async function recordDelivery(input: RecordInput): Promise<"recorded" | "duplicate"> {
  try {
    await prisma.prismWebhookDelivery.create({
      data: {
        deliveryId: input.deliveryId,
        event: input.event,
        action: input.action,
        installationGithubId: input.installationGithubId ? BigInt(input.installationGithubId) : null,
        payload: JSON.stringify(input.payload),
        payloadSha256: input.payloadSha256,
      },
    });
    return "recorded";
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return "duplicate";
    throw e;
  }
}

export type ClaimedDelivery = {
  id: number;
  deliveryId: string;
  event: string;
  action: string | null;
  installationGithubId: bigint | null;
  payload: string;
  attempts: number;
  leaseToken: string;
};

export async function claimDeliveries(limit = 10, now: Date = new Date(), leaseMs: number = LEASE_MS): Promise<ClaimedDelivery[]> {
  // A lapsed lease with no attempts left is finished: stop it here instead of claiming it again.
  await prisma.$executeRaw`
    UPDATE prism_webhook_deliveries
       SET status = 'failed', lease_token = NULL, lease_expires_at = NULL, processed_at = ${now}, last_error = 'lease expired after the last attempt'
     WHERE status = 'processing' AND lease_expires_at < ${now} AND attempts >= ${MAX_DELIVERY_ATTEMPTS}`;
  const token = randomUUID();
  const expires = new Date(now.getTime() + leaseMs);
  return prisma.$queryRaw<ClaimedDelivery[]>`
    UPDATE prism_webhook_deliveries AS d
       SET status = 'processing', lease_token = ${token}, lease_expires_at = ${expires}, attempts = d.attempts + 1
     WHERE d.id IN (
       SELECT id FROM prism_webhook_deliveries
        WHERE status = 'received' OR (status = 'processing' AND lease_expires_at < ${now})
        ORDER BY received_at, id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED)
    RETURNING d.id, d.delivery_id AS "deliveryId", d.event, d.action, d.installation_github_id AS "installationGithubId",
              d.payload, d.attempts, d.lease_token AS "leaseToken"`;
}

/** Mark a claimed delivery done. False when the lease was lost (someone else owns it now): the caller must not assume it finished. */
export async function completeDelivery(id: number, leaseToken: string, now: Date = new Date()): Promise<boolean> {
  const r = await prisma.prismWebhookDelivery.updateMany({
    where: { id, leaseToken, status: "processing" },
    data: { status: "done", leaseToken: null, leaseExpiresAt: null, processedAt: now, lastError: null },
  });
  return r.count === 1;
}

/** Release a claimed delivery after a failure: back to `received` for another try, or `failed` when the attempts are used up. */
export async function failDelivery(id: number, leaseToken: string, attempts: number, code: string, now: Date = new Date()): Promise<boolean> {
  const final = attempts >= MAX_DELIVERY_ATTEMPTS;
  const r = await prisma.prismWebhookDelivery.updateMany({
    where: { id, leaseToken, status: "processing" },
    data: { status: final ? "failed" : "received", leaseToken: null, leaseExpiresAt: null, processedAt: final ? now : null, lastError: code.slice(0, 200) },
  });
  return r.count === 1;
}

/** Give every delivery that failed for good all its attempts again (handlers are idempotent). Returns how many. */
export async function retryFailedDeliveries(): Promise<number> {
  return (await prisma.prismWebhookDelivery.updateMany({ where: { status: "failed" }, data: { status: "received", attempts: 0, processedAt: null, lastError: null } })).count;
}

/** Delete finished deliveries past retention. Returns how many rows went. */
export async function pruneDeliveries(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - DELIVERY_RETENTION_DAYS * 86_400_000);
  const r = await prisma.prismWebhookDelivery.deleteMany({ where: { status: { in: ["done", "failed"] }, receivedAt: { lt: cutoff } } });
  return r.count;
}

export type InboxStats = { received: number; processing: number; failed: number; oldestPendingSeconds: number | null; lastReceivedAt: Date | null };

export async function inboxStats(now: Date = new Date()): Promise<InboxStats> {
  const [received, processing, failed, oldest, last] = await Promise.all([
    prisma.prismWebhookDelivery.count({ where: { status: "received" } }),
    prisma.prismWebhookDelivery.count({ where: { status: "processing" } }),
    prisma.prismWebhookDelivery.count({ where: { status: "failed" } }),
    prisma.prismWebhookDelivery.findFirst({ where: { status: { in: ["received", "processing"] } }, orderBy: { receivedAt: "asc" }, select: { receivedAt: true } }),
    prisma.prismWebhookDelivery.findFirst({ orderBy: { receivedAt: "desc" }, select: { receivedAt: true } }),
  ]);
  return {
    received,
    processing,
    failed,
    oldestPendingSeconds: oldest ? Math.max(0, Math.floor((now.getTime() - oldest.receivedAt.getTime()) / 1000)) : null,
    lastReceivedAt: last?.receivedAt ?? null,
  };
}
