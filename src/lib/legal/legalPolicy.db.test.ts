import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Needs a fresh, throwaway PostgreSQL with every migration applied (see docs/auth-foundation.md). Published legal
// versions and acknowledgments can never be deleted — that is the point — so a reused database cannot be reset by
// the test, and the scenarios below depend on starting with none.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the legal policy database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma } = await import("@/lib/db");
const { getEffectiveVersion } = await import("./effective");

const tag = randomBytes(4).toString("hex");
const MIN = 60_000;
const DAY = 86_400_000;
let termsId: number;
let privacyId: number;
let userId: number;
let otherUserId: number;

beforeAll(async () => {
  const existing = await prisma.legalDocumentVersion.count({ where: { status: { not: "draft" } } });
  if (existing > 0) throw new Error("This suite needs a fresh database: published legal versions already exist and cannot be removed.");
  termsId = (await prisma.legalDocument.upsert({ where: { type: "terms" }, update: {}, create: { type: "terms" } })).id;
  privacyId = (await prisma.legalDocument.upsert({ where: { type: "privacy" }, update: {}, create: { type: "privacy" } })).id;
  const mk = (n: string) => prisma.user.create({ data: { name: n, email: `${n}-${tag}@example.test`, passwordHash: "x", role: "user" } });
  userId = (await mk("legal-a")).id;
  otherUserId = (await mk("legal-b")).id;
});

afterAll(() => prisma.$disconnect());

let nextVersion = 0;
const draft = (documentId: number, over: Record<string, unknown> = {}) =>
  prisma.legalDocumentVersion.create({
    data: { documentId, version: ++nextVersion, title: "Terms", body: "Body text", createdBy: userId, ...over },
  });
const publish = (id: number, effectiveAt: Date | null, over: Record<string, unknown> = {}) =>
  prisma.legalDocumentVersion.update({ where: { id }, data: { status: "published", effectiveAt, publishedBy: userId, ...over } });

describe("legal version lifecycle (database trigger)", () => {
  it("cannot be created already published", async () => {
    await expect(draft(termsId, { status: "published", effectiveAt: new Date(), publishedAt: new Date(), publishedBy: userId, contentSha256: "a".repeat(64) })).rejects.toThrow(/created as drafts/);
  });

  it("a new draft cannot arrive with publication fields pre-filled", async () => {
    const d = await draft(termsId, { publishedAt: new Date("2020-01-01"), publishedBy: userId, contentSha256: "f".repeat(64) });
    expect([d.publishedAt, d.publishedBy, d.contentSha256]).toEqual([null, null, null]);
    await prisma.legalDocumentVersion.delete({ where: { id: d.id } });
  });

  it("a draft can be edited, but not renumbered or moved to another document", async () => {
    const d = await draft(termsId);
    const edited = await prisma.legalDocumentVersion.update({ where: { id: d.id }, data: { body: "Edited", title: "Terms v?" } });
    expect(edited.body).toBe("Edited");
    await expect(prisma.legalDocumentVersion.update({ where: { id: d.id }, data: { version: 99 } })).rejects.toThrow(/cannot change its document or version/);
    await expect(prisma.legalDocumentVersion.update({ where: { id: d.id }, data: { documentId: privacyId } })).rejects.toThrow(/cannot change its document or version/);
    await prisma.legalDocumentVersion.delete({ where: { id: d.id } }); // a draft may be discarded
  });

  it("publishing needs an effective date, a publisher, and a date that is not in the past", async () => {
    const d = await draft(termsId);
    await expect(publish(d.id, null)).rejects.toThrow(/effective_at is required|violates check/);
    await expect(publish(d.id, new Date(Date.now() - 10 * MIN))).rejects.toThrow(/cannot be in the past/);
    await expect(publish(d.id, new Date(), { publishedBy: null })).rejects.toThrow(/published_by is required|violates check/);
    await prisma.legalDocumentVersion.delete({ where: { id: d.id } });
  });

  it("the database stamps published_at and the content hash; values the application sends are ignored", async () => {
    const d = await draft(termsId, { title: "Terms of use", body: "Clause 1.\nClause 2." });
    const effective = new Date(Date.now() - 30_000); // within clock slack
    const p = await publish(d.id, effective, { publishedAt: new Date("2001-01-01"), contentSha256: "0".repeat(64) });
    expect(p.status).toBe("published");
    expect(Math.abs(p.publishedAt!.getTime() - Date.now())).toBeLessThan(60_000);
    expect(p.contentSha256).toBe(createHash("sha256").update("Terms of use\nClause 1.\nClause 2.").digest("hex"));
  });

  it("a published version is immutable: no edit, no un-publish, no delete, through the client or raw SQL", async () => {
    const v = await prisma.legalDocumentVersion.findFirstOrThrow({ where: { documentId: termsId, status: "published" } });
    for (const data of [{ body: "silently changed" }, { title: "x" }, { effectiveAt: new Date(Date.now() + DAY) }, { status: "draft" }, { contentSha256: "1".repeat(64) }, { version: 50 }]) {
      await expect(prisma.legalDocumentVersion.update({ where: { id: v.id }, data }), JSON.stringify(data)).rejects.toThrow(/immutable/);
    }
    await expect(prisma.legalDocumentVersion.delete({ where: { id: v.id } })).rejects.toThrow(/cannot be removed/);
    await expect(prisma.$executeRaw`UPDATE legal_document_versions SET body = 'raw edit' WHERE id = ${v.id}`).rejects.toThrow(/immutable/);
    await expect(prisma.$executeRaw`DELETE FROM legal_document_versions WHERE id = ${v.id}`).rejects.toThrow(/cannot be removed/);
    expect((await prisma.legalDocumentVersion.findUniqueOrThrow({ where: { id: v.id } })).body).toBe("Clause 1.\nClause 2.");
  });

  it("effective dates must strictly increase, so which version is in force is never ambiguous", async () => {
    const v1 = await prisma.legalDocumentVersion.findFirstOrThrow({ where: { documentId: termsId, status: "published" } });
    const d = await draft(termsId, { body: "second" });
    await expect(publish(d.id, v1.effectiveAt!)).rejects.toThrow(/later than every other published version/);
    await expect(publish(d.id, new Date(v1.effectiveAt!.getTime() - 1000))).rejects.toThrow(/later than every other|cannot be in the past/);
    await prisma.legalDocumentVersion.delete({ where: { id: d.id } });
  });

  it("another document's dates do not constrain this one", async () => {
    const d = await draft(privacyId, { title: "Privacy", body: "We collect…" });
    const p = await publish(d.id, new Date(Date.now() + 7 * DAY));
    expect(p.status).toBe("published");
  });
});

describe("future effective dates and withdrawal", () => {
  it("a version published for the future is not in force until its date; the earlier one stays in force", async () => {
    const inForce = await getEffectiveVersion("terms");
    expect(inForce?.version).toBeDefined();
    const d = await draft(termsId, { title: "Terms 2", body: "Next terms" });
    const future = new Date(Date.now() + 2 * DAY);
    await publish(d.id, future);
    expect((await getEffectiveVersion("terms"))?.versionId).toBe(inForce!.versionId);
    expect((await getEffectiveVersion("terms", new Date(future.getTime() + 1000)))?.versionId).toBe(d.id);
    expect(await getEffectiveVersion("privacy")).toBeNull(); // its only version starts next week
    expect((await getEffectiveVersion("privacy", new Date(Date.now() + 8 * DAY)))?.version).toBeDefined();
  });

  it("a not-yet-effective version can be withdrawn, with content untouched; it is then final and never in force", async () => {
    const d = await draft(termsId, { title: "Terms 3", body: "Mistake" });
    await publish(d.id, new Date(Date.now() + 5 * DAY));
    const w = await prisma.legalDocumentVersion.update({ where: { id: d.id }, data: { status: "withdrawn" } });
    expect(w.withdrawnAt).not.toBeNull();
    expect(w.body).toBe("Mistake");
    await expect(prisma.legalDocumentVersion.update({ where: { id: d.id }, data: { status: "published" } })).rejects.toThrow(/final/);
    await expect(prisma.legalDocumentVersion.update({ where: { id: d.id }, data: { body: "x" } })).rejects.toThrow(/final/);
    expect((await getEffectiveVersion("terms", new Date(Date.now() + 30 * DAY)))?.versionId).not.toBe(d.id);
  });

  it("withdrawal cannot smuggle in an edit", async () => {
    const d = await draft(termsId, { title: "Terms 4", body: "Original" });
    await publish(d.id, new Date(Date.now() + 9 * DAY));
    await expect(prisma.legalDocumentVersion.update({ where: { id: d.id }, data: { status: "withdrawn", body: "Rewritten" } })).rejects.toThrow(/immutable/);
    await expect(prisma.legalDocumentVersion.update({ where: { id: d.id }, data: { status: "withdrawn", effectiveAt: new Date(Date.now() + 99 * DAY) } })).rejects.toThrow(/immutable/);
  });

  it("a version that has taken effect can never be withdrawn", async () => {
    const v = await prisma.legalDocumentVersion.findFirstOrThrow({ where: { documentId: termsId, status: "published", effectiveAt: { lte: new Date() } } });
    await expect(prisma.legalDocumentVersion.update({ where: { id: v.id }, data: { status: "withdrawn" } })).rejects.toThrow(/immutable/);
  });

  it("only a published version can be withdrawn", async () => {
    const d = await draft(termsId);
    await expect(prisma.legalDocumentVersion.update({ where: { id: d.id }, data: { status: "withdrawn" } })).rejects.toThrow(/only a published version/);
    await prisma.legalDocumentVersion.delete({ where: { id: d.id } });
  });
});

describe("policy acknowledgments are an append-only record", () => {
  let publishedId: number;
  beforeAll(async () => {
    publishedId = (await prisma.legalDocumentVersion.findFirstOrThrow({ where: { documentId: termsId, status: "published", effectiveAt: { lte: new Date() } } })).id;
  });

  it("records user, version, kind, source and time", async () => {
    const a = await prisma.policyAcknowledgment.create({ data: { userId, versionId: publishedId, kind: "terms_acceptance", source: "accept_page" } });
    expect(a).toMatchObject({ userId, versionId: publishedId, kind: "terms_acceptance", source: "accept_page" });
    expect(Math.abs(a.acknowledgedAt.getTime() - Date.now())).toBeLessThan(60_000);
  });

  it("keeps contractual acceptance, privacy disclosure and optional consent as separate rows", async () => {
    for (const kind of ["privacy_notice_viewed", "optional_consent:analytics"]) {
      await prisma.policyAcknowledgment.create({ data: { userId, versionId: publishedId, kind, source: "accept_page" } });
    }
    const kinds = (await prisma.policyAcknowledgment.findMany({ where: { userId, versionId: publishedId } })).map((r) => r.kind).sort();
    expect(kinds).toEqual(["optional_consent:analytics", "privacy_notice_viewed", "terms_acceptance"]);
  });

  it("is once per user, version and kind — including under concurrent submits", async () => {
    await expect(prisma.policyAcknowledgment.create({ data: { userId, versionId: publishedId, kind: "terms_acceptance", source: "accept_page" } })).rejects.toThrow(/Unique constraint/);
    const attempts = await Promise.allSettled(
      Array.from({ length: 4 }, () => prisma.policyAcknowledgment.create({ data: { userId: otherUserId, versionId: publishedId, kind: "terms_acceptance", source: "accept_page" } }))
    );
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.policyAcknowledgment.count({ where: { userId: otherUserId, versionId: publishedId, kind: "terms_acceptance" } })).toBe(1);
  });

  it("cannot be recorded against a draft or a withdrawn version", async () => {
    const d = await draft(termsId, { body: "unpublished" });
    await expect(prisma.policyAcknowledgment.create({ data: { userId, versionId: d.id, kind: "terms_acceptance", source: "accept_page" } })).rejects.toThrow(/published version/);
    await prisma.legalDocumentVersion.delete({ where: { id: d.id } });
    const withdrawn = await prisma.legalDocumentVersion.findFirstOrThrow({ where: { documentId: termsId, status: "withdrawn" } });
    await expect(prisma.policyAcknowledgment.create({ data: { userId, versionId: withdrawn.id, kind: "terms_acceptance", source: "accept_page" } })).rejects.toThrow(/published version/);
  });

  it("is never updated or deleted, and a user holding one cannot be hard-deleted", async () => {
    const row = await prisma.policyAcknowledgment.findFirstOrThrow({ where: { userId } });
    await expect(prisma.policyAcknowledgment.update({ where: { id: row.id }, data: { kind: "other" } })).rejects.toThrow(/append-only/);
    await expect(prisma.policyAcknowledgment.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM policy_acknowledgments`).rejects.toThrow(/append-only/);
    await expect(prisma.user.delete({ where: { id: userId } })).rejects.toThrow();
  });
});
