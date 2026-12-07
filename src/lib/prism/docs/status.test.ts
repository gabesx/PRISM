import { beforeEach, describe, expect, it, vi } from "vitest";

const db = {
  settings: [] as { key: string; value: string }[],
  installation: null as null | { githubId: bigint; permissions: string | null },
  linked: 0,
  account: "allofresh",
};
vi.mock("@/lib/db", () => ({
  prisma: {
    setting: { findMany: async () => db.settings },
    prismInstallation: { findFirst: async () => db.installation },
    prismGithubConnection: { count: async () => db.linked },
  },
}));
vi.mock("../flags", () => ({ allowedAccountLogin: async () => db.account }));
process.env.SETTINGS_ENCRYPTION_KEY = "a-long-enough-encryption-key-0123";

const { encryptSecret } = await import("@/lib/secretBox");
const { docsSetupStatus, SETUP_ISSUE_TEXT } = await import("./status");
const env = (o: Record<string, string>) => o as unknown as NodeJS.ProcessEnv;
const PUBLIC = env({ APP_PUBLIC_URL: "https://performance.example" });
const good = () => {
  process.env.SETTINGS_ENCRYPTION_KEY = "a-long-enough-encryption-key-0123";
  db.settings = [
    { key: "prism.docs.client_id", value: JSON.stringify("Iv1.abcdef123456") },
    { key: "prism.docs.client_secret", value: JSON.stringify(encryptSecret("s3cret-value")) },
  ];
  db.installation = { githubId: BigInt(777), permissions: JSON.stringify({ metadata: "read", contents: "read" }) };
  db.linked = 0;
  db.account = "allofresh";
};
beforeEach(good);
const codes = async (e = PUBLIC, origin: string | null = null) => (await docsSetupStatus(origin, e)).issues.map((i) => i.code);

describe("docsSetupStatus", () => {
  it("is Ready to connect with everything in place, and zero linked accounts is valid", async () => {
    const s = await docsSetupStatus(null, PUBLIC);
    expect(s.ready).toBe(true);
    expect(s.issues).toEqual([]);
    expect(s.linkedAccounts).toBe(0);
    expect(s.callbackUrl).toBe("https://performance.example/api/prism/docs/connect/callback");
  });
  it("linked accounts are reported separately from readiness", async () => {
    db.linked = 4;
    expect(await docsSetupStatus(null, PUBLIC)).toMatchObject({ ready: true, linkedAccounts: 4 });
    db.settings = [];
    expect(await docsSetupStatus(null, PUBLIC)).toMatchObject({ ready: false, linkedAccounts: 4 });
  });
  it("each missing piece is its own setup issue", async () => {
    db.settings = [];
    expect(await codes()).toEqual(["client_id_missing", "client_secret_missing"]);
    good();
    db.installation = { githubId: BigInt(1), permissions: JSON.stringify({ metadata: "read" }) };
    expect(await codes()).toEqual(["contents_not_approved"]);
    db.installation = { githubId: BigInt(1), permissions: JSON.stringify({ metadata: "read", contents: "write" }) };
    expect(await codes()).toEqual(["contents_not_approved"]); // only read counts
    db.installation = null;
    expect(await codes()).toEqual(["installation_missing"]);
    db.account = "";
    expect(await codes()).toEqual(["account_not_chosen"]);
    good();
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    expect((await codes()).includes("encryption_key_missing")).toBe(true);
  });
  it("unreadable and invalid credentials are setup issues, not crashes", async () => {
    db.settings[1] = { key: "prism.docs.client_secret", value: JSON.stringify("enc:v1:AAAA:BBBB:CCCC") };
    expect(await codes()).toEqual(["client_secret_unreadable"]);
    good();
    db.settings[0] = { key: "prism.docs.client_id", value: JSON.stringify("bad id") };
    expect(await codes()).toEqual(["client_id_invalid"]);
  });
  it("callback problems are setup issues: APP_PUBLIC_URL invalid, or no usable address at all", async () => {
    expect(await codes(env({ APP_PUBLIC_URL: "http://nope.example/x" }))).toEqual(["public_url_invalid"]);
    expect(await codes(env({}), null)).toEqual(["origin_unavailable"]);
    expect(await codes(env({}), "https://site.example")).toEqual([]);
    expect((await docsSetupStatus(null, env({ APP_PUBLIC_URL: "http://nope.example/x" }))).callbackUrl).toBeNull();
  });
  it("the status carries only fixed sentences, codes, a public URL and counts: never a secret or a client ID value", async () => {
    for (const mutate of [good, () => { db.settings[1] = { key: "prism.docs.client_secret", value: JSON.stringify("enc:v1:AAAA:BBBB:CCCC") }; }, () => { db.settings = []; }]) {
      good();
      mutate();
      const text = JSON.stringify(await docsSetupStatus("https://site.example", PUBLIC));
      expect(text).not.toMatch(/s3cret|Iv1\.|enc:v1|AAAA|decrypt|GCM|auth tag/i);
    }
    for (const t of Object.values(SETUP_ISSUE_TEXT)) expect(t).not.toMatch(/GCM|auth tag|stack/i);
  });
});
