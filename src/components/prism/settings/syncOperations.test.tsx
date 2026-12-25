import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { HealthSnapshot } from "@/lib/prism/installations";
import SetupChecklist from "./SetupChecklist";
import { setupSteps } from "./setupSteps";
import SyncCard, { retryNotice } from "./SyncCard";

const repo = { repositoryId: 4, fullName: "o/r", status: "idle", backfillComplete: true, lastSuccessAt: null, lastErrorCode: null, pausedUntil: null, pullRequests: 3, openPullRequests: 1, deadLetters: 0 };
const ready: HealthSnapshot = {
  state: "ok", reasons: [], enabled: true, config: { appId: true, privateKey: true, webhookSecret: true }, accountLogin: "o",
  installations: [{ id: 1, githubId: "1", accountLogin: "o", accountType: "Organization", status: "active", repositorySelection: "all", permissions: {}, permissionDrift: [], permissionSet: "B", lastCheckedAt: null, lastOkAt: null, lastErrorCode: null }],
  repositories: { discovered: 1, onboarded: 1, disabled: 0, removed: 0 },
  sync: { enabled: true, repositories: [repo], queue: { pending: 0, inFlight: 0, dead: 0, oldestPendingSeconds: null } },
  inbox: { received: 0, processing: 0, failed: 0, oldestPendingSeconds: null, lastReceivedAt: null },
};
const card = (health: HealthSnapshot) => renderToStaticMarkup(<SyncCard health={health} busy={false} act={vi.fn()} run={vi.fn()} version={0} onSyncNow={vi.fn()} />);

describe("setup checklist", () => {
  const open = (h: HealthSnapshot) => setupSteps(h).filter((s) => !s.done).map((s) => s.id);
  it("has nothing left when everything is in place", () => {
    expect(open(ready)).toEqual([]);
    expect(renderToStaticMarkup(<SetupChecklist health={ready} />)).toContain("Setup is complete");
  });
  it("is all to do on a new installation", () => {
    const fresh: HealthSnapshot = { ...ready, enabled: false, config: { appId: false, privateKey: false, webhookSecret: false }, accountLogin: "", installations: [], repositories: { discovered: 0, onboarded: 0, disabled: 0, removed: 0 }, sync: { ...ready.sync, enabled: false, repositories: [] } };
    expect(open(fresh)).toHaveLength(setupSteps(fresh).length);
    expect(renderToStaticMarkup(<SetupChecklist health={fresh} />)).toContain("0 of 9 steps done.");
  });
  it("does not count a suspended installation, missing permissions or an unfinished first synchronisation as done", () => {
    expect(open({ ...ready, installations: [{ ...ready.installations[0], status: "suspended" }] })).toEqual(["installed", "permissions"]);
    expect(open({ ...ready, installations: [{ ...ready.installations[0], permissionSet: "A" }] })).toEqual(["permissions"]);
    expect(open({ ...ready, sync: { ...ready.sync, repositories: [repo, { ...repo, repositoryId: 5, backfillComplete: false }] } })).toEqual(["backfill"]);
  });
});

describe("retry", () => {
  it("is not offered while nothing was given up on", () => expect(card(ready)).not.toContain("Retry"));
  it("is offered for the repository and for everything, each button with its own name", () => {
    const h = card({ ...ready, sync: { ...ready.sync, repositories: [{ ...repo, deadLetters: 2 }], queue: { ...ready.sync.queue, dead: 2 } }, inbox: { ...ready.inbox, failed: 1 } });
    expect(h).toContain('aria-label="Retry o/r"');
    expect(h).toContain("Retry all");
    expect(h).toContain("2 pull request refreshes and 1 webhook delivery");
  });
  it("is offered for a first synchronisation that stopped on an error", () => expect(card({ ...ready, sync: { ...ready.sync, repositories: [{ ...repo, status: "error", backfillComplete: false }] } })).toContain('aria-label="Retry o/r"'));
  it("is disabled while sync is off", () => {
    expect(card({ ...ready, sync: { ...ready.sync, enabled: false, queue: { ...ready.sync.queue, dead: 1 } } })).toMatch(/disabled=""[^>]*>Retry all/);
  });
  it("says what was put back, not that it worked", () => {
    expect(retryNotice({ pullRequests: 0, deliveries: 0 })).toBe("Nothing had to be put back in the queue.");
    expect(retryNotice({ pullRequests: 1, deliveries: 2 })).toBe("Put back in the queue: 1 pull request and 2 webhook deliveries. They are tried again in the background.");
  });
});
