import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Real PostgreSQL, throwaway database only (same refusal as the other database tests).
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the activity log database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { recordSecurityEvent } = await import("@/lib/audit/security");
const { listActivity } = await import("./activity");

let userId = 0;
let personId = 0;
beforeAll(async () => {
  userId = (await prisma.user.create({ data: { name: "Activity Ann", email: `activity-${Date.now()}@example.test` } })).id;
  personId = (await prisma.prismExecutorPerson.create({ data: { name: `Activity Bo ${Date.now()}` } })).id;
  await recordSecurityEvent({ actorId: userId, action: "prism.repository_onboarded", resourceType: "prism_repository", resourceId: 1, details: { repository: "o/r" } });
  await recordSecurityEvent({ actorId: userId, action: "prism.executor_set", resourceType: "prism_pull_request", resourceId: 9, after: { executorPersonId: personId }, details: { repository: "o/r", number: 9 } });
  await prisma.auditLog.create({ data: { userId, action: "prism.github_docs_connected", details: '{"githubLogin":"ann-private"}' } });
  await prisma.auditLog.create({ data: { userId, action: "auth.login_failed", category: "security" } });
});
afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { userId } });
  await prisma.prismExecutorPerson.deleteMany({ where: { id: personId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe("listActivity", () => {
  it("lists PRISM changes newest first, and never a personal GitHub link or a sign-in event", async () => {
    const mine = (await listActivity({ limit: 100 })).items.filter((i) => i.actor === "Activity Ann");
    expect(mine.map((i) => i.subject)).toEqual(["o/r#9", "o/r"]);
    expect(mine[0].what).toMatch(/^set Activity Bo \d+ as the person who did$/);
    expect(JSON.stringify(mine)).not.toContain("ann-private");
  });
  it("limits to an area and continues where the page ended", async () => {
    expect((await listActivity({ area: "comments", limit: 100 })).items.filter((i) => i.actor === "Activity Ann")).toEqual([]);
    const first = await listActivity({ limit: 1 });
    expect(first.nextBeforeId).toBe(first.items[0].id);
    const second = await listActivity({ limit: 1, beforeId: first.nextBeforeId! });
    expect(second.items[0].id).toBeLessThan(first.items[0].id);
  });
});
