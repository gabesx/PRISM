import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The webhook endpoint, end to end except the database and GitHub. What is proven here: nothing is acknowledged before the delivery is stored,
 * a bad signature stores nothing, and what is stored is the minimised payload, never the raw body.
 */
const SECRET = "test-webhook-secret-0123456789";
const flag = { on: true, sync: false };
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => flag.on, syncEnabled: async () => flag.on && flag.sync }));
vi.mock("@/lib/rateLimit", () => ({ hitRateLimit: vi.fn(async () => ({ allowed: true, count: 1, retryAfterSeconds: 600 })) }));
const events: string[] = [];
const record = vi.fn(async (): Promise<"recorded" | "duplicate"> => {
  events.push("stored");
  return "recorded";
});
vi.mock("@/lib/prism/inbox", () => ({ recordDelivery: (...a: unknown[]) => (record as (...x: unknown[]) => Promise<"recorded" | "duplicate">)(...a) }));
const sweep = vi.fn(async () => ({ claimed: 0, done: 0, failed: 0, pruned: 0 }));
vi.mock("@/lib/prism/process", () => ({ sweepInbox: () => sweep() }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => void) => void fn() }));

const { POST } = await import("./route");
const { hitRateLimit } = await import("@/lib/rateLimit");

const DELIVERY = "9f8e7d6c-1234-4abc-8def-0123456789ab";
const payload = {
  action: "added",
  sender: { login: "an-employee", email: "private@example.com" },
  installation: { id: 77, account: { login: "allofresh", type: "Organization" }, repository_selection: "selected" },
  repositories_added: [{ id: 5, full_name: "allofresh/wms", private: true, html_url: "https://example.com/secret" }],
};
const sign = (raw: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
const send = (raw: string, headers: Record<string, string | undefined> = {}) => {
  const h: Record<string, string> = { "x-github-event": "installation_repositories", "x-github-delivery": DELIVERY, "x-hub-signature-256": sign(raw), "content-type": "application/json" };
  for (const [k, v] of Object.entries(headers)) if (v === undefined) delete h[k];
  else h[k] = v;
  return POST(new NextRequest("http://localhost/api/prism/webhooks/github", { method: "POST", body: raw, headers: h }));
};

beforeEach(() => {
  process.env.PRISM_GITHUB_WEBHOOK_SECRET = SECRET;
  delete process.env.PRISM_GITHUB_WEBHOOK_SECRET_PREVIOUS;
  flag.on = true;
  flag.sync = false;
  events.length = 0;
  record.mockClear();
  sweep.mockClear();
  record.mockImplementation(async () => {
    events.push("stored");
    return "recorded";
  });
});

describe("acknowledgement only after durable persistence", () => {
  it("stores first, then answers 202", async () => {
    const res = await send(JSON.stringify(payload));
    events.push("answered");
    expect(res.status).toBe(202);
    expect(events).toEqual(["stored", "answered"]);
    expect(record).toHaveBeenCalledTimes(1);
  });
  it("answers 5xx, never 2xx, when the delivery cannot be stored, so GitHub shows a failed delivery", async () => {
    record.mockImplementation(async () => {
      throw new Error("db down");
    });
    const res = await send(JSON.stringify(payload));
    expect(res.status).toBe(503);
    expect(sweep).not.toHaveBeenCalled();
    expect(JSON.stringify(await res.json())).not.toContain("db down");
  });
  it("a redelivery of an already stored delivery is acknowledged without a second write being attempted twice as new work", async () => {
    record.mockImplementation(async () => "duplicate");
    const res = await send(JSON.stringify(payload));
    expect(res.status).toBe(200);
    expect((await res.json()).duplicate).toBe(true);
    expect(sweep).not.toHaveBeenCalled();
  });
  it("processing is started only after the response path, and only for a newly stored delivery", async () => {
    await send(JSON.stringify(payload));
    expect(sweep).toHaveBeenCalledTimes(1);
  });
});

describe("what is stored", () => {
  it("is the minimised payload plus the raw body's hash: no sender, no email, no URLs, no repository names", async () => {
    const raw = JSON.stringify(payload);
    await send(raw);
    const arg = (record.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    const stored = JSON.stringify(arg);
    expect(arg.deliveryId).toBe(DELIVERY);
    expect(arg.event).toBe("installation_repositories");
    expect(arg.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    for (const leaked of ["an-employee", "private@example.com", "https://example.com/secret", "sender"]) expect(stored).not.toContain(leaked);
    expect(stored).not.toContain("allofresh/wms"); // not even repository names: the handlers re-read the list from GitHub
    expect(stored).toContain("repositoryCounts");
  });
});

describe("refusals store nothing", () => {
  it("a wrong signature, a missing signature and a body altered after signing are 401", async () => {
    const raw = JSON.stringify(payload);
    expect((await send(raw, { "x-hub-signature-256": sign(raw, "someone-elses-secret-0000") })).status).toBe(401);
    expect((await send(raw, { "x-hub-signature-256": undefined })).status).toBe(401);
    expect((await send(raw + " ", { "x-hub-signature-256": sign(raw) })).status).toBe(401);
    expect(record).not.toHaveBeenCalled();
  });
  it("counts only FAILED verifications against the sender, and cuts a flood off with 429", async () => {
    vi.mocked(hitRateLimit).mockResolvedValueOnce({ allowed: false, count: 31, retryAfterSeconds: 600 });
    const raw = JSON.stringify(payload);
    expect((await send(raw, { "x-hub-signature-256": "sha256=" + "0".repeat(64) })).status).toBe(429);
    vi.mocked(hitRateLimit).mockClear();
    expect((await send(raw)).status).toBe(202);
    expect(hitRateLimit).not.toHaveBeenCalled(); // a valid delivery is never throttled
  });
  it("is closed (404) while PRISM is off, and 503 when no webhook secret is configured", async () => {
    flag.on = false;
    expect((await send(JSON.stringify(payload))).status).toBe(404);
    flag.on = true;
    delete process.env.PRISM_GITHUB_WEBHOOK_SECRET;
    expect((await send(JSON.stringify(payload))).status).toBe(503);
    expect(record).not.toHaveBeenCalled();
  });
  it("refuses an oversize body (413) before anything is stored", async () => {
    const big = JSON.stringify({ ...payload, pad: "x".repeat(1_048_576) });
    expect((await send(big)).status).toBe(413);
    expect(record).not.toHaveBeenCalled();
  });
  it("answers 200 {ignored} for an event Phase A does not take, and stores nothing; refuses a bad delivery id, bad JSON and a malformed payload", async () => {
    const raw = JSON.stringify(payload);
    const ignored = await send(raw, { "x-github-event": "pull_request" });
    expect(ignored.status).toBe(200);
    expect((await ignored.json()).ignored).toBe(true);
    expect((await send(raw, { "x-github-delivery": "not-a-uuid" })).status).toBe(400);
    const notJson = "{nope";
    expect((await send(notJson, { "x-hub-signature-256": sign(notJson) })).status).toBe(400);
    const malformed = JSON.stringify({ action: "added", installation: { id: "x" } });
    expect((await send(malformed, { "x-hub-signature-256": sign(malformed) })).status).toBe(400);
    expect(record).not.toHaveBeenCalled();
  });
  it("a body signed with the PREVIOUS secret is accepted during a rotation", async () => {
    process.env.PRISM_GITHUB_WEBHOOK_SECRET_PREVIOUS = "previous-webhook-secret-9876543";
    const raw = JSON.stringify(payload);
    expect((await send(raw, { "x-hub-signature-256": sign(raw, "previous-webhook-secret-9876543") })).status).toBe(202);
  });
});

describe("secrets and payloads never leave the endpoint", () => {
  it("no console output, and no response body, carries the secret, a signature, a header or the payload", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const raw = JSON.stringify(payload);
    const results = [
      await send(raw),
      await send(raw, { "x-hub-signature-256": sign(raw, "someone-elses-secret-0000") }),
      await send(raw, { "x-hub-signature-256": undefined }),
      await send(raw, { "x-github-event": "push" }),
    ];
    record.mockImplementation(async () => {
      throw new Error(`boom ${SECRET}`);
    });
    results.push(await send(raw));
    const bodies = await Promise.all(results.map((r) => r.text()));
    const everything = bodies.join("\n") + spies.flatMap((s) => s.mock.calls).map((c) => c.map(String).join(" ")).join("\n");
    for (const forbidden of [SECRET, sign(raw), "an-employee", "private@example.com", "x-hub-signature"]) expect(everything).not.toContain(forbidden);
    spies.forEach((s) => s.mockRestore());
  });
});

describe("pull request events", () => {
  const SHA = "b".repeat(40);
  const prEvent = { action: "synchronize", repository: { id: 5001, full_name: "allofresh/wms" }, sender: { login: "an-employee" }, pull_request: { number: 12, title: "Confidential title", body: "secret body", head: { sha: SHA } } };
  const sendPr = (event: string, body: unknown) => send(JSON.stringify(body), { "x-github-event": event, "x-hub-signature-256": sign(JSON.stringify(body)) });

  it("are ignored (200, nothing stored) while pull request sync is off", async () => {
    const res = await sendPr("pull_request", prEvent);
    expect(res.status).toBe(200);
    expect((await res.json()).ignored).toBe(true);
    expect(record).not.toHaveBeenCalled();
  });
  it("with sync on, are stored as a hint (repository and number) with no title, body, sender or repository name, then acknowledged", async () => {
    flag.sync = true;
    const res = await sendPr("pull_request", prEvent);
    expect(res.status).toBe(202);
    const arg = (record.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(arg.event).toBe("pull_request");
    expect(arg.payload).toMatchObject({ repository: { id: "5001" }, pullRequestNumbers: [12] });
    for (const leaked of ["Confidential", "secret body", "an-employee", "wms"]) expect(JSON.stringify(arg)).not.toContain(leaked);
  });
  it("a comment on a plain issue, and a check that names no pull request or commit, are acknowledged without being stored", async () => {
    flag.sync = true;
    expect((await (await sendPr("issue_comment", { action: "created", repository: { id: 5001 }, issue: { number: 4 }, comment: { body: "x" } })).json()).ignored).toBe(true);
    expect((await (await sendPr("check_run", { action: "completed", repository: { id: 5001 }, check_run: { pull_requests: [] } })).json()).ignored).toBe(true);
    expect(record).not.toHaveBeenCalled();
  });
  it("a malformed pull request payload is refused with 400 and stores nothing", async () => {
    flag.sync = true;
    expect((await sendPr("pull_request", { action: "opened", repository: { id: 5001 } })).status).toBe(400);
    expect(record).not.toHaveBeenCalled();
  });
});

