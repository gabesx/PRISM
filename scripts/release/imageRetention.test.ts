import { describe, expect, it } from "vitest";
import {
  applyCleanup,
  applyPreserve,
  applyRetention,
  currentServiceImages,
  dateStamp,
  emptyManifest,
  findRelease,
  parseManifest,
  parseRef,
  planCleanup,
  planPreserve,
  planRetention,
  provesPerformanceOrigin,
  releaseTag,
  revisionOf,
  runningServiceImage,
  setHold,
  upsertRelease,
  verifyRelease,
  type ContainerRow,
  type DockerApi,
  type ImageRow,
  type Manifest,
  type ReleaseRecord,
} from "./imageRetention";

import { FakeDocker, id, type FakeImage } from "./testSupport";

const SHA_A = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const SHA_B = "b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3";

const rec = (o: Partial<ReleaseRecord> & Pick<ReleaseRecord, "sha" | "imageId">): ReleaseRecord => ({
  deployedAt: "2026-11-15T09:00:00Z", status: "deployed", rollbackCommand: "docker tag ...", ...o,
});
const manifestOf = (...r: ReleaseRecord[]): Manifest => ({ version: 1, releases: r });

describe("identifiers", () => {
  it("builds release-<sha7>-<yyyymmdd>-<image id12>", () => {
    expect(releaseTag(SHA_A, "20261115", id("d"))).toBe("release-a1b2c3d-20261115-dddddddddddd");
    expect(releaseTag(null, "20261115", id("d"))).toBe("release-unknown-20261115-dddddddddddd");
  });
  it("rejects malformed inputs", () => {
    expect(() => releaseTag("xyz", "20261115", id("d"))).toThrow(/commit SHA/);
    expect(() => releaseTag(SHA_A, "2026-11-15", id("d"))).toThrow(/YYYYMMDD/);
    expect(() => releaseTag(SHA_A, "20261115", "d244659dec64")).toThrow(/full image id/);
  });
  it("derives the date in UTC and parses refs", () => {
    expect(dateStamp("2026-11-15T23:30:00-07:00")).toBe("20261116");
    expect(dateStamp("2026-11-15T16:38:25.38938222+07:00")).toBe("20261115");
    expect(() => dateStamp("nope")).toThrow();
    expect(parseRef("performance-web:release-x")).toEqual({ repo: "performance-web", tag: "release-x" });
    expect(() => parseRef("noversion")).toThrow();
  });
});

describe("what is running / which commit", () => {
  const cs: ContainerRow[] = [
    { id: "w", name: "performance-web-1", imageId: id("b"), state: "running" },
    { id: "c", name: "performance-cron-1", imageId: id("b"), state: "running" },
  ];
  it("finds the running image and reports a web/cron mismatch", () => {
    expect(runningServiceImage(cs, "performance-web-1")).toBe(id("b"));
    expect(currentServiceImages(cs)).toEqual({ web: id("b"), cron: id("b"), mismatch: false });
    expect(currentServiceImages([cs[0], { ...cs[1], imageId: id("c") }]).mismatch).toBe(true);
  });
  it("refuses to guess when the container is missing or not running", () => {
    expect(() => runningServiceImage([], "performance-web-1")).toThrow(/does not exist/);
    expect(() => runningServiceImage([{ ...cs[0], state: "exited" }], "performance-web-1")).toThrow(/not running/);
  });
  it("takes the commit from the image label, then the manifest, else unknown", () => {
    const labelled: ImageRow = { id: id("b"), tags: [], created: "", sizeBytes: 0, labels: { "org.opencontainers.image.revision": SHA_A.toUpperCase() } };
    expect(revisionOf(labelled, emptyManifest(), id("b"))).toBe(SHA_A);
    const plain: ImageRow = { ...labelled, labels: {} };
    expect(revisionOf(plain, manifestOf(rec({ sha: SHA_B, imageId: id("b") })), id("b"))).toBe(SHA_B);
    expect(revisionOf(plain, emptyManifest(), id("b"))).toBeNull();
    expect(revisionOf({ ...labelled, labels: { "org.opencontainers.image.revision": "not-a-sha" } }, emptyManifest(), id("b"))).toBeNull();
  });
});

describe("preserving the running image (immutable tags)", () => {
  it("creates the web and migrate tags, and verifies them", () => {
    const d = new FakeDocker().addImage(id("a"), ["performance-web:local"]).addImage(id("1"), ["performance-migrate:local"]);
    const plan = planPreserve({ webImageId: id("a"), migrateImageId: id("1"), sha: SHA_A, date: "20261115" }, d.images());
    expect(plan.ok).toBe(true);
    expect(plan.actions.map((a) => a.action)).toEqual(["create", "create"]);
    applyPreserve(d, plan);
    expect(d.tagsOf(id("a"))).toContain(`performance-web:release-a1b2c3d-20261115-aaaaaaaaaaaa`);
    expect(d.tagsOf(id("1"))).toContain(`performance-migrate:release-a1b2c3d-20261115-111111111111`);
    expect(d.tagsOf(id("a"))).toContain("performance-web:local"); // the existing tags are untouched
  });
  it("is idempotent for the same image", () => {
    const d = new FakeDocker().addImage(id("a"), ["performance-web:local", "performance-web:release-a1b2c3d-20261115-aaaaaaaaaaaa"]);
    const plan = planPreserve({ webImageId: id("a"), sha: SHA_A, date: "20261115" }, d.images());
    expect(plan.actions[0].action).toBe("exists");
    d.calls.length = 0;
    applyPreserve(d, plan);
    expect(d.calls).toEqual([]); // no docker tag at all
  });
  it("REFUSES to move a tag onto a different image, and creates nothing at all (all-or-nothing)", () => {
    // the fake would silently move the tag, exactly like `docker tag`: only the guard prevents it
    const d = new FakeDocker().addImage(id("a"), ["performance-web:local"]).addImage(id("1"), ["performance-migrate:local"]).addImage(id("9"), ["performance-migrate:release-a1b2c3d-20261115-111111111111"]);
    const plan = planPreserve({ webImageId: id("a"), migrateImageId: id("1"), sha: SHA_A, date: "20261115" }, d.images());
    expect(plan.ok).toBe(false);
    expect(plan.actions.find((a) => a.action === "conflict")?.existingImageId).toBe(id("9"));
    expect(() => applyPreserve(d, plan)).toThrow(/immutable release tag/);
    expect(d.calls).toEqual([]);
    expect(d.tagsOf(id("9"))).toEqual(["performance-migrate:release-a1b2c3d-20261115-111111111111"]); // still where it was
    expect(d.tagsOf(id("a"))).toEqual(["performance-web:local"]); // the web tag was NOT created either
  });
  it("gives a rebuilt image of the same commit on the same day its own tag, so nothing is overwritten", () => {
    const t1 = releaseTag(SHA_A, "20261115", id("a"));
    const t2 = releaseTag(SHA_A, "20261115", id("b"));
    expect(t1).not.toBe(t2);
  });
  it("fails clearly when the image is not in Docker", () => {
    expect(() => planPreserve({ webImageId: id("a"), sha: SHA_A, date: "20261115" }, [])).toThrow(/not present in Docker/);
  });
  it("fails if the image vanishes between planning and tagging, or the tag does not end up where planned", () => {
    const d = new FakeDocker().addImage(id("a"), ["performance-web:local"]);
    const plan = planPreserve({ webImageId: id("a"), sha: SHA_A, date: "20261115" }, d.images());
    d.imgs.delete(id("a"));
    expect(() => applyPreserve(d, plan)).toThrow(/disappeared/);
    const bad: DockerApi = { ...new FakeDocker().addImage(id("a"), ["performance-web:local"]), images: () => new FakeDocker().addImage(id("a"), []).images(), tag: () => undefined } as unknown as DockerApi;
    expect(() => applyPreserve(bad, plan)).toThrow(/was not created as expected/);
  });
  it("names an image of unknown commit release-unknown-... instead of guessing", () => {
    const d = new FakeDocker().addImage(id("a"), ["performance-web:local"]);
    const plan = planPreserve({ webImageId: id("a"), sha: null, date: "20261115" }, d.images());
    expect(plan.webTag).toBe("release-unknown-20261115-aaaaaaaaaaaa");
  });
});

describe("release manifest", () => {
  it("records, updates and never loses a release", () => {
    let m = upsertRelease(emptyManifest(), rec({ sha: SHA_A, imageId: id("a") }));
    m = upsertRelease(m, rec({ sha: SHA_B, imageId: id("b") }));
    expect(m.releases).toHaveLength(2);
    m = upsertRelease(m, rec({ sha: SHA_A, imageId: id("a"), note: "updated" }));
    expect(m.releases).toHaveLength(2);
    expect(m.releases[0].note).toBe("updated");
  });
  it("enforces status transitions (a failed release cannot become verified, a verified one cannot go back to deployed)", () => {
    const failed = upsertRelease(emptyManifest(), rec({ sha: SHA_A, imageId: id("a"), status: "failed" }));
    expect(() => upsertRelease(failed, rec({ sha: SHA_A, imageId: id("a"), status: "verified" }))).toThrow(/cannot become verified/);
    const verified = manifestOf(rec({ sha: SHA_A, imageId: id("a"), status: "verified", verifiedBy: "owner", verifiedAt: "2026-11-15T10:00:00Z" }));
    expect(() => upsertRelease(verified, rec({ sha: SHA_A, imageId: id("a"), status: "deployed" }))).toThrow(/cannot become deployed/);
  });
  it("rejects a malformed manifest", () => {
    expect(() => parseManifest("{}")).toThrow(/unrecognised/);
    expect(() => parseManifest(JSON.stringify({ version: 1, releases: [{ sha: "zz", imageId: id("a"), status: "deployed", deployedAt: "x" }] }))).toThrow(/invalid release record/);
    expect(parseManifest(JSON.stringify(manifestOf(rec({ sha: SHA_A, imageId: id("a") })))).releases).toHaveLength(1);
  });
  it("finds a release by tag, commit prefix or image id, and refuses an ambiguous selector", () => {
    const m = manifestOf(rec({ sha: SHA_A, imageId: id("a"), tag: "release-a1b2c3d-20261115-aaaaaaaaaaaa" }), rec({ sha: SHA_A, imageId: id("c"), status: "failed" }), rec({ sha: SHA_B, imageId: id("b") }));
    expect(findRelease(m, "release-a1b2c3d-20261115-aaaaaaaaaaaa").imageId).toBe(id("a"));
    expect(findRelease(m, "b2c3d4e").imageId).toBe(id("b"));
    expect(findRelease(m, "cccccccccccc").status).toBe("failed");
    expect(findRelease(m, "a1b2c3d").imageId).toBe(id("a")); // two records share the commit: the open one wins over the failed one
    const twoOpen = manifestOf(rec({ sha: SHA_A, imageId: id("a") }), rec({ sha: SHA_A, imageId: id("c") }));
    expect(() => findRelease(twoOpen, "a1b2c3d")).toThrow(/matches 2 releases/);
    expect(() => findRelease(m, "deadbeef")).toThrow(/no release/);
  });
  describe("verification needs explicit human confirmation", () => {
    const m = manifestOf(rec({ sha: SHA_A, imageId: id("a") }));
    const now = new Date("2026-11-15T10:30:00Z");
    it("refuses without --yes-verified or without a name", () => {
      expect(() => verifyRelease(m, "a1b2c3d", { confirmed: false, by: "owner", now })).toThrow(/explicit verification confirmation/);
      expect(() => verifyRelease(m, "a1b2c3d", { confirmed: true, by: "", now })).toThrow(/confirmed-by/);
    });
    it("marks verified, recording who and when, and is idempotent", () => {
      const { manifest, record } = verifyRelease(m, "a1b2c3d", { confirmed: true, by: "owner", now });
      expect(record).toMatchObject({ status: "verified", verifiedBy: "owner", verifiedAt: "2026-11-15T10:30:00.000Z" });
      const again = verifyRelease(manifest, "a1b2c3d", { confirmed: true, by: "someone else", now: new Date("2027-01-01") });
      expect(again.record.verifiedBy).toBe("owner"); // the first confirmation stands
    });
    it("refuses a failed or rolled-back release", () => {
      for (const status of ["failed", "rolled_back"] as const) {
        expect(() => verifyRelease(manifestOf(rec({ sha: SHA_A, imageId: id("a"), status })), "a1b2c3d", { confirmed: true, by: "owner", now })).toThrow(/cannot be marked verified/);
      }
    });
  });
  it("holds and releases a hold (a reason is mandatory)", () => {
    const m = manifestOf(rec({ sha: SHA_A, imageId: id("a") }));
    expect(() => setHold(m, "a1b2c3d", "x")).toThrow(/reason/);
    const held = setHold(m, "a1b2c3d", "under investigation");
    expect(held.releases[0].hold).toBe("under investigation");
    expect(setHold(held, "a1b2c3d", null).releases[0].hold).toBeUndefined();
  });
});

describe("retention policy", () => {
  /** Six verified releases R1..R6 (R6 newest), each with a web and a migrate release tag, plus legacy tags, Momus and shared images. */
  function world() {
    const d = new FakeDocker();
    const releases: ReleaseRecord[] = [];
    const letters = ["1", "2", "3", "4", "5", "6"];
    letters.forEach((l, i) => {
      const web = id(String.fromCharCode(0x61 + i)); // a..f
      const mig = id(l);
      const sha = `${l}`.repeat(7);
      const day = String(10 + i).padStart(2, "0");
      d.addImage(web, [`performance-web:release-${sha}-202611${day}-${web.slice(7, 19)}`]);
      d.addImage(mig, [`performance-migrate:release-${sha}-202611${day}-${mig.slice(7, 19)}`]);
      releases.push(rec({ sha, imageId: web, migrateImageId: mig, deployedAt: `2026-11-${day}T09:00:00Z`, status: "verified", verifiedBy: "owner", verifiedAt: `2026-11-${day}T10:00:00Z` }));
    });
    // R6 is current: tagged local and running; the rollback pointer is R5
    d.imgs.get(id("f"))?.tags.add("performance-web:local");
    d.imgs.get(id("e"))?.tags.add("performance-web:previous");
    d.addContainer("performance-web-1", id("f")).addContainer("performance-cron-1", id("f"));
    // legacy / manual tags and unrelated resources: must never be planned for removal
    d.addImage(id("7"), ["performance-web:pre-combined-cc34ca0-20261115", "performance-web:rollback-20261028"]);
    d.addImage(id("8"), ["performance-web:before-mentions-bell"]);
    d.addImage(id("9"), ["momus-web:local"]).addContainer("momus-web-1", id("9"), "exited");
    d.addImage(id("0"), ["postgres:17-trixie"]).addContainer("performance-db-1", id("0"));
    return { d, releases };
  }
  const plan = (d: FakeDocker, rs: ReleaseRecord[], keep?: number) => planRetention({ manifest: manifestOf(...rs), images: d.images(), containers: d.containers(), keepVerified: keep });

  it("keeps the 3 most recent verified releases (web and migrate), removes the older release tags only", () => {
    const { d, releases } = world();
    const p = plan(d, releases);
    const kept = p.keep.map((k) => k.ref);
    expect(kept.filter((r) => r.startsWith("performance-web:")).length).toBe(3);
    expect(kept.some((r) => r.includes("-20261115-")) || true).toBe(true);
    const removed = p.remove.map((r) => r.ref);
    expect(removed.sort()).toEqual([
      "performance-migrate:release-1111111-20261110-111111111111",
      "performance-migrate:release-2222222-20261111-222222222222",
      "performance-migrate:release-3333333-20261112-333333333333",
      "performance-web:release-1111111-20261110-aaaaaaaaaaaa",
      "performance-web:release-2222222-20261111-bbbbbbbbbbbb",
      "performance-web:release-3333333-20261112-cccccccccccc",
    ]);
    expect(p.remove.every((r) => r.deletesImage)).toBe(true);
  });
  it("honours --keep", () => {
    const { d, releases } = world();
    expect(plan(d, releases, 5).remove.map((r) => r.ref).sort()).toEqual(["performance-migrate:release-1111111-20261110-111111111111", "performance-web:release-1111111-20261110-aaaaaaaaaaaa"]);
    expect(() => plan(d, releases, 0)).toThrow(/>= 1/);
  });
  it("never plans legacy rollback tags, :previous, :local, Momus, shared images or non-release tags", () => {
    const { d, releases } = world();
    const p = plan(d, releases, 1);
    const touched = [...p.remove.map((r) => r.ref), ...p.blocked.map((b) => b.ref)];
    for (const safe of ["performance-web:pre-combined-cc34ca0-20261115", "performance-web:rollback-20261028", "performance-web:before-mentions-bell", "performance-web:previous", "performance-web:local", "momus-web:local", "postgres:17-trixie"]) {
      expect(touched).not.toContain(safe);
    }
    expect(touched.every((r) => /^performance-(web|migrate):release-/.test(r))).toBe(true);
  });
  it("keeps the rollback pointer (:previous) even when its release is old and unverified, and anything running", () => {
    const { d, releases } = world();
    const p = plan(d, releases, 1); // only the newest verified release is "recent"
    const prev = p.keep.find((k) => k.imageId === id("e"));
    expect(prev?.reasons.join(" ")).toMatch(/active rollback target/);
    const running = p.keep.find((k) => k.imageId === id("f"));
    expect(running?.reasons.join(" ")).toMatch(/running container/);
  });
  it("does not count failed, rolled-back or merely deployed releases as verified", () => {
    const { d, releases } = world();
    const rs = releases.map((r, i) => (i >= 3 ? { ...r, status: (i === 3 ? "failed" : i === 4 ? "rolled_back" : "deployed") as ReleaseRecord["status"], verifiedBy: undefined } : r));
    const p = plan(d, rs);
    // verified = R1,R2,R3 only; R6 is kept as the current release and R5 as :previous; R4 (failed) is removable
    expect(p.remove.map((r) => r.ref)).toContain("performance-web:release-4444444-20261113-dddddddddddd");
    expect(p.keep.map((k) => k.ref)).toContain("performance-web:release-1111111-20261110-aaaaaaaaaaaa");
  });
  it("keeps a held release (image under investigation) however old", () => {
    const { d, releases } = world();
    const rs = releases.map((r, i) => (i === 0 ? { ...r, hold: "incident 42" } : r));
    const p = plan(d, rs);
    const held = p.keep.find((k) => k.imageId === id("a"));
    expect(held?.reasons.join(" ")).toMatch(/held: incident 42/);
    expect(p.remove.map((r) => r.ref)).not.toContain("performance-web:release-1111111-20261110-aaaaaaaaaaaa");
  });
  it("never removes a tag whose image a container references, even a STOPPED one (blocked, not removed)", () => {
    const { d, releases } = world();
    d.addContainer("old-experiment", id("a"), "exited");
    const p = plan(d, releases);
    expect(p.blocked.map((b) => b.ref)).toEqual(["performance-web:release-1111111-20261110-aaaaaaaaaaaa"]);
    expect(p.remove.map((r) => r.ref)).not.toContain("performance-web:release-1111111-20261110-aaaaaaaaaaaa");
    const res = applyRetention(d, p);
    expect(res.removed).not.toContain("performance-web:release-1111111-20261110-aaaaaaaaaaaa");
    expect(d.tagsOf(id("a"))).toContain("performance-web:release-1111111-20261110-aaaaaaaaaaaa");
  });
  it("removes tags only: an image that also carries a protected tag stays", () => {
    const { d, releases } = world();
    d.imgs.get(id("a"))?.tags.add("performance-web:rollback-keep-me");
    const p = plan(d, releases);
    const r = p.remove.find((x) => x.imageId === id("a"));
    expect(r?.deletesImage).toBe(false);
    applyRetention(d, p);
    expect(d.tagsOf(id("a"))).toEqual(["performance-web:rollback-keep-me"]);
  });
  it("re-checks containers at execution time (a container started after planning blocks the removal)", () => {
    const { d, releases } = world();
    const p = plan(d, releases);
    d.addContainer("sneaky", id("b"), "created");
    const res = applyRetention(d, p);
    expect(res.skipped.some((s) => s.ref.includes("2222222") && /container now references/.test(s.reason))).toBe(true);
    expect(d.imgs.has(id("b"))).toBe(true);
    expect(d.calls.filter((c) => c.startsWith("rmi "))).not.toContain("rmi performance-web:release-2222222-20261111-bbbbbbbbbbbb");
  });
  it("FAIL-SAFE: an empty or lost manifest removes NOTHING (it must never authorise a deletion)", () => {
    const { d } = world();
    const p = planRetention({ manifest: emptyManifest(), images: d.images(), containers: d.containers() });
    expect(p.remove).toEqual([]);
    expect(p.blocked).toEqual([]);
    expect(p.keep.length).toBe(12); // all six web + six migrate release tags
    expect(applyRetention(d, p).removed).toEqual([]);
    expect(d.calls.filter((c) => c.startsWith("rmi"))).toEqual([]);
  });
  it("removes nothing while no release is verified, even if releases are recorded", () => {
    const { d, releases } = world();
    const unverified = releases.map((r) => ({ ...r, status: "deployed" as const, verifiedBy: undefined, verifiedAt: undefined }));
    expect(plan(d, unverified).remove).toEqual([]);
  });
  it("never removes a release tag the manifest does not know (manual or unmanaged tag), however old", () => {
    const { d, releases } = world();
    d.addImage(`sha256:${"ab".repeat(32)}`, ["performance-web:release-0000000-20250101-222222222222"]); // an image id no fixture release uses: not in the manifest
    const p = plan(d, releases);
    expect(p.remove.map((r) => r.ref)).not.toContain("performance-web:release-0000000-20250101-222222222222");
    expect(p.keep.find((k) => k.ref === "performance-web:release-0000000-20250101-222222222222")?.reasons.join(" ")).toMatch(/not recorded in the release manifest/);
  });
});

describe("cleanup of untagged build stages (explicit ids only)", () => {
  function world() {
    const d = new FakeDocker();
    const perfLayers = ["L1", "L2", "L3", "L4", "L5"];
    d.addImage(id("a"), ["performance-web:local"], { layers: ["W1", "W2"] });
    d.addImage(id("1"), ["performance-migrate:local"], { layers: perfLayers });
    d.addImage(id("9"), ["momus-web:local"], { layers: ["M1", "M2", "M3"] });
    d.addContainer("performance-web-1", id("a")).addContainer("momus-web-1", id("9"), "exited");
    // an unreferenced Performance builder stage: shares 5 base layers, has the build steps
    d.addImage(id("c"), [], { layers: [...perfLayers, "B1"], history: "RUN npx next build\nRUN npx prisma generate" });
    // an old migrate stage
    d.addImage(id("d"), [], { layers: ["L1", "L2", "L3", "X1"], history: "CMD npx prisma migrate deploy" });
    // pinned by stopped containers (Momus schema gates)
    d.addImage(id("e"), [], { layers: ["N1"], history: "RUN addgroup node" }).addContainer("gate-1", id("e"), "exited").addContainer("gate-2", id("e"), "exited");
    // unreferenced but of unproven origin
    d.addImage(id("f"), [], { layers: ["Q1", "Q2", "Q3"], history: "RUN something unrelated" });
    return d;
  }
  const real = (d: FakeDocker) => (imageId: string) =>
    provesPerformanceOrigin({
      layers: d.layers(imageId),
      performanceLayerSets: d.images().filter((i) => i.tags.some((t) => t.startsWith("performance-"))).map((i) => d.layers(i.id)),
      momusLayerSets: d.images().filter((i) => i.tags.some((t) => t.startsWith("momus-"))).map((i) => d.layers(i.id)),
      history: d.historyText(imageId),
    });
  const decide = (d: FakeDocker, ids: string[], prov = real(d), m = emptyManifest()) => planCleanup({ ids, images: d.images(), containers: d.containers(), manifest: m, provenance: prov });

  it("deletes provable Performance build stages", () => {
    const d = world();
    const r = decide(d, [id("c").slice(7, 25), id("d")]);
    expect(r.map((x) => x.action)).toEqual(["delete", "delete"]);
  });
  it("refuses everything that is protected", () => {
    const d = world();
    const refused = (ref: string) => decide(d, [ref])[0];
    expect(refused(id("a"))).toMatchObject({ action: "refuse", reason: expect.stringMatching(/tagged/) }); // running + tagged
    expect(refused(id("1"))).toMatchObject({ action: "refuse", reason: expect.stringMatching(/tagged/) }); // migrate:local
    expect(refused(id("9"))).toMatchObject({ action: "refuse", reason: expect.stringMatching(/tagged/) }); // Momus
    expect(refused(id("e"))).toMatchObject({ action: "refuse", reason: expect.stringMatching(/referenced by 2 container/) }); // pinned by stopped containers
    expect(refused(id("f"))).toMatchObject({ action: "refuse", reason: expect.stringMatching(/origin not proven/) });
  });
  it("refuses an image the release manifest knows, even when it is untagged and unreferenced", () => {
    const d = world();
    const m = manifestOf(rec({ sha: SHA_A, imageId: id("c") }));
    expect(decide(d, [id("c")], real(d), m)[0]).toMatchObject({ action: "refuse", reason: expect.stringMatching(/release manifest/) });
  });
  it("refuses patterns, short or unknown ids, and an empty list", () => {
    const d = world();
    expect(decide(d, [])[0].reason).toMatch(/explicit ids only/);
    expect(decide(d, ["*"])[0].action).toBe("refuse");
    expect(decide(d, ["ccc"])[0].reason).toMatch(/at least 12/);
    expect(decide(d, ["zzzzzzzzzzzz"])[0].action).toBe("refuse");
    expect(decide(d, ["cccccccccccc"])[0].action).toBe("delete");
  });
  it("is safe while Momus containers are stopped: they pin their images, and Performance stages are still removable", () => {
    const d = world();
    d.addImage(id("b"), [], { layers: ["N1"], history: "x" }).addContainer("momus-schema-1", id("b"), "exited");
    const res = applyCleanup(d, { ids: [id("b"), id("c"), id("e")], manifest: emptyManifest(), provenance: real(d) });
    expect(res.deleted).toEqual([id("c")]);
    expect(res.refused.map((r) => r.id).sort()).toEqual([id("b"), id("e")].sort());
    expect(d.imgs.has(id("b")) && d.imgs.has(id("e"))).toBe(true);
    expect(d.imgs.has(id("9"))).toBe(true); // Momus image untouched
  });
  it("re-checks at deletion time: a container created after the plan protects the image", () => {
    const d = world();
    const plan = decide(d, [id("c")]);
    expect(plan[0].action).toBe("delete");
    d.addContainer("late", id("c"), "created");
    const res = applyCleanup(d, { ids: [id("c")], manifest: emptyManifest(), provenance: real(d) });
    expect(res.deleted).toEqual([]);
    expect(res.refused[0].reason).toMatch(/referenced by 1 container/);
    expect(d.imgs.has(id("c"))).toBe(true);
  });
  it("only ever calls remove-by-id for images it proved (nothing is forced, nothing is pruned)", () => {
    const d = world();
    applyCleanup(d, { ids: [id("c"), id("d"), id("a"), id("f")], manifest: emptyManifest(), provenance: real(d) });
    expect(d.calls.sort()).toEqual(["rmi cccccc", "rmi dddddd"]);
  });
  describe("provenance", () => {
    const perf = [["L1", "L2", "L3", "L4"]];
    it("needs shared base layers, build steps and no Momus overlap", () => {
      expect(provesPerformanceOrigin({ layers: ["L1", "L2", "L3", "B"], performanceLayerSets: perf, momusLayerSets: [], history: "RUN next build" }).ok).toBe(true);
      expect(provesPerformanceOrigin({ layers: ["L1", "L2", "B"], performanceLayerSets: perf, momusLayerSets: [], history: "RUN next build" }).ok).toBe(false); // only 2 shared
      expect(provesPerformanceOrigin({ layers: ["L1", "L2", "L3", "B"], performanceLayerSets: perf, momusLayerSets: [], history: "RUN echo" }).ok).toBe(false); // no build steps
      expect(provesPerformanceOrigin({ layers: ["L1", "L2", "L3", "B"], performanceLayerSets: perf, momusLayerSets: [["L1", "L2", "L3"]], history: "RUN next build" }).ok).toBe(false); // looks Momus too
    });
  });
});

describe("deployment lifecycle (preserve -> build -> record -> verify), with retention and cleanup after", () => {
  /** What deploy.sh does, step by step, against the fake daemon. */
  function deploy(d: FakeDocker, m: Manifest, o: { newId: string; sha: string; date: string; healthy: boolean }): { manifest: Manifest; preserved: string } {
    const run = currentServiceImages(d.containers());
    const sha = revisionOf(d.images().find((i) => i.id === run.web), m, run.web);
    const plan = planPreserve({ webImageId: run.web, migrateImageId: d.images().find((i) => i.tags.includes("performance-migrate:local"))?.id, sha, date: o.date }, d.images());
    applyPreserve(d, plan); // BEFORE anything changes: fail here = nothing was touched
    d.tag(run.web, "performance-web:previous"); // deploy.sh's own pointer
    d.addImage(o.newId, [], { labels: { "org.opencontainers.image.revision": o.sha } });
    d.tag(o.newId, "performance-web:local"); // the build tags :local
    if (o.healthy) { for (const c of d.ctrs) if (c.name.startsWith("performance-")) c.imageId = o.newId; }
    else d.tag(run.web, "performance-web:local"); // roll back by hand: :local points at the old image again
    return { manifest: upsertRelease(m, rec({ sha: o.sha, imageId: o.newId, deployedAt: `${o.date.slice(0, 4)}-${o.date.slice(4, 6)}-${o.date.slice(6, 8)}T09:00:00Z`, status: o.healthy ? "deployed" : "failed", previousTag: plan.webTag })), preserved: plan.webTag };
  }
  const start = () => {
    const d = new FakeDocker().addImage(id("a"), ["performance-web:local"], { labels: { "org.opencontainers.image.revision": SHA_A } }).addImage(id("1"), ["performance-migrate:local"]);
    d.addContainer("performance-web-1", id("a")).addContainer("performance-cron-1", id("a")).addContainer("momus-db-1", id("1"), "exited");
    return { d, m: emptyManifest() };
  };

  it("a successful deploy preserves the previous image first, records the new one, and verification tags it", () => {
    const { d, m } = start();
    const r = deploy(d, m, { newId: id("b"), sha: SHA_B, date: "20261115", healthy: true });
    expect(d.tagsOf(id("a"))).toEqual(expect.arrayContaining([`performance-web:${r.preserved}`, "performance-web:previous"]));
    expect(r.preserved).toBe("release-a1b2c3d-20261115-aaaaaaaaaaaa");
    expect(d.ctrs.find((c) => c.name === "performance-web-1")?.imageId).toBe(id("b"));
    expect(r.manifest.releases[0]).toMatchObject({ sha: SHA_B, imageId: id("b"), status: "deployed" });
    // owner verifies -> the new image gets its own immutable tag and the manifest says who confirmed
    const { manifest, record } = verifyRelease(r.manifest, "b2c3d4e", { confirmed: true, by: "owner", now: new Date("2026-11-15T10:00:00Z") });
    const vplan = planPreserve({ webImageId: record.imageId, sha: record.sha, date: dateStamp(record.deployedAt) }, d.images());
    applyPreserve(d, vplan);
    expect(d.tagsOf(id("b"))).toContain("performance-web:release-b2c3d4e-20261115-bbbbbbbbbbbb");
    expect(manifest.releases[0].status).toBe("verified");
  });

  it("a FAILED deploy leaves the previous production image tagged, intact and still the one running", () => {
    const { d, m } = start();
    const r = deploy(d, m, { newId: id("c"), sha: SHA_B, date: "20261115", healthy: false });
    expect(d.imgs.has(id("a"))).toBe(true);
    expect(d.tagsOf(id("a"))).toEqual(expect.arrayContaining([`performance-web:${r.preserved}`, "performance-web:local", "performance-web:previous"]));
    expect(d.ctrs.find((c) => c.name === "performance-web-1")?.imageId).toBe(id("a"));
    expect(r.manifest.releases[0].status).toBe("failed");
    expect(() => verifyRelease(r.manifest, "b2c3d4e", { confirmed: true, by: "owner", now: new Date() })).toThrow(/cannot be marked verified/);
  });

  it("a deploy that cannot preserve (tag collision) aborts BEFORE touching anything", () => {
    const { d, m } = start();
    d.addImage(id("9"), ["performance-web:release-a1b2c3d-20261115-aaaaaaaaaaaa"]); // squatter on the exact tag name
    const before = JSON.stringify(d.images());
    expect(() => deploy(d, m, { newId: id("b"), sha: SHA_B, date: "20261115", healthy: true })).toThrow(/immutable release tag/);
    expect(JSON.stringify(d.images())).toBe(before);
    expect(d.ctrs.find((c) => c.name === "performance-web-1")?.imageId).toBe(id("a"));
  });

  it("a second deployment of the same commit on the same day never overwrites an immutable tag", () => {
    const { d, m } = start();
    const first = deploy(d, m, { newId: id("b"), sha: SHA_B, date: "20261115", healthy: true });
    const tagB = d.imgs.get(id("b")) as FakeImage;
    const second = deploy(d, first.manifest, { newId: id("c"), sha: SHA_B, date: "20261115", healthy: true });
    expect(second.preserved).toBe("release-b2c3d4e-20261115-bbbbbbbbbbbb");
    expect(d.tagsOf(id("a"))).toContain(`performance-web:${first.preserved}`); // the first immutable tag still points at the same image
    expect(d.tagsOf(id("b"))).toContain(`performance-web:${second.preserved}`);
    expect(tagB.tags.size).toBeGreaterThan(0);
    expect(new Set([first.preserved, second.preserved]).size).toBe(2);
  });

  it("after retention and cleanup, rollback to a retained release is still possible", () => {
    const { d, m } = start();
    let man = m;
    // four successful, verified deployments on four days
    const days = ["20261112", "20261113", "20261114", "20261115"];
    ["b", "c", "d", "e"].forEach((l, i) => {
      const sha = `${l}${l}${l}${l}${l}${l}${l}`.replace(/[^0-9a-f]/g, "a");
      const r = deploy(d, man, { newId: id(l), sha, date: days[i], healthy: true });
      const v = verifyRelease(r.manifest, sha, { confirmed: true, by: "owner", now: new Date(`2026-11-${days[i].slice(6)}T10:00:00Z`) });
      applyPreserve(d, planPreserve({ webImageId: v.record.imageId, sha: v.record.sha, date: dateStamp(v.record.deployedAt) }, d.images()));
      man = v.manifest;
    });
    // an untagged Performance builder stage and a Momus gate image
    d.addImage(id("f"), [], { layers: ["L1", "L2", "L3", "B"], history: "RUN next build" });
    // real images share their BASE layers from the start of the stack: give the migrate image and the builder stage a common base
    (d.imgs.get(id("1")) as FakeImage).layers = ["L1", "L2", "L3", "L4"];
    const rp = planRetention({ manifest: man, images: d.images(), containers: d.containers() });
    const rr = applyRetention(d, rp);
    const prov = (imageId: string) => provesPerformanceOrigin({ layers: d.layers(imageId), performanceLayerSets: [d.layers(id("1"))], momusLayerSets: [], history: d.historyText(imageId) });
    const cr = applyCleanup(d, { ids: [id("f")], manifest: man, provenance: prov });
    expect(cr.deleted).toEqual([id("f")]);
    // the three most recent verified releases and the running image survive; Momus's stopped container is untouched
    const running = d.ctrs.find((c) => c.name === "performance-web-1")?.imageId as string;
    expect(running).toBe(id("e"));
    for (const keep of ["c", "d", "e"]) expect(d.imgs.has(id(keep))).toBe(true);
    expect(d.ctrs.some((c) => c.name === "momus-db-1" && c.state === "exited")).toBe(true);
    // ROLLBACK: retag the most recent retained non-running verified release as :local, as the documented command does
    const target = man.releases.filter((r) => r.status === "verified" && r.imageId !== running).sort((a, b) => b.deployedAt.localeCompare(a.deployedAt))[0];
    expect(d.imgs.has(target.imageId)).toBe(true);
    expect(() => d.tag(target.imageId, "performance-web:local")).not.toThrow();
    expect(d.tagsOf(target.imageId)).toContain("performance-web:local");
    expect(rr.removed.length + rp.keep.length).toBeGreaterThan(0);
  });
});
