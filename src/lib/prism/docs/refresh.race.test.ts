import { beforeEach, describe, expect, it, vi } from "vitest";

// Two reads of one page meet a token GitHub has just stopped accepting. Real withDocs and userToken, one stored row, and a GitHub where every refresh
// invalidates the previous token.
type Stored = { userId: number; status: string; githubUserId: bigint; accessTokenEnc: string; refreshTokenEnc: string | null; accessExpiresAt: Date | null; refreshExpiresAt: Date | null; lastOkAt: Date | null };
const h = vi.hoisted(() => ({ row: null as unknown as Stored }));
vi.mock("@/lib/db", () => ({
  prisma: {
    prismGithubConnection: {
      findUnique: async () => ({ ...h.row }),
      updateMany: async ({ where, data }: { where: { accessTokenEnc?: string }; data: Partial<Stored> }) => {
        if (where.accessTokenEnc !== undefined && where.accessTokenEnc !== h.row.accessTokenEnc) return { count: 0 };
        Object.assign(h.row, data);
        return { count: 1 };
      },
    },
  },
}));
vi.mock("@/lib/secretBox", () => ({ decryptSecret: (s: string) => s, encryptSecret: (s: string) => s, isEncryptionConfigured: () => true }));
vi.mock("./credentials", () => ({ loadDocsAuthConfig: async () => ({ ok: true, config: { clientId: "c", clientSecret: "s" } }) }));
vi.mock("./installation", () => ({ docsInstallation: async () => ({ org: "o", installation: { installationId: "9", contentsGranted: true } }) }));
import { PrismGithubError } from "../github/errors";
import { withDocs, type DocsCtx } from "./service";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let refreshes = 0;
let live = "";
const github = async (_url: string, init?: RequestInit) => {
  if (JSON.parse(String(init!.body)).refresh_token !== `R${refreshes}`) return new Response(JSON.stringify({ error: "bad_refresh_token" }));
  refreshes++;
  live = `T${refreshes}`;
  return new Response(JSON.stringify({ access_token: live, refresh_token: `R${refreshes}`, expires_in: 28800 }));
};
/** A read whose attempts take these many milliseconds and succeed only with the token GitHub accepts at that moment. */
const read = (...ms: number[]) => async (c: DocsCtx) => {
  await wait(ms.shift() ?? 0);
  if (c.token !== live) throw new PrismGithubError("unauthorized", 401);
  return "ok";
};

beforeEach(() => {
  refreshes = 0;
  live = "revoked early";
  h.row = { userId: 1, status: "active", githubUserId: BigInt(5), accessTokenEnc: "T0", refreshTokenEnc: "R0", accessExpiresAt: new Date(Date.now() + 3_600_000), refreshExpiresAt: null, lastOkAt: null };
});

describe("a token refused before its recorded expiry", () => {
  it("is refreshed once: the slower read takes the token the faster one obtained, and nobody has to reconnect", async () => {
    const r = await Promise.all([withDocs(1, "read", read(5, 40), { fetch: github }), withDocs(1, "read", read(20, 5), { fetch: github })]);
    expect(r).toEqual([{ ok: true, value: "ok" }, { ok: true, value: "ok" }]);
    expect(refreshes).toBe(1);
    expect(h.row.status).toBe("active");
  });
  it("is a reconnect when the fresh token is refused too", async () => {
    const r = await withDocs(1, "read", async () => { throw new PrismGithubError("unauthorized", 401); }, { fetch: github });
    expect(r).toMatchObject({ ok: false, failure: { code: "reconnect" } });
    expect(h.row.status).toBe("needs_reconnect");
  });
});
