import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadManifest, main, saveManifest, type Io } from "./imageCli";
import { emptyManifest, type Manifest, type ReleaseRecord } from "./imageRetention";
import { FakeDocker, id } from "./testSupport";

const SHA_A = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const SHA_B = "b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3";
const dir = mkdtempSync(join(tmpdir(), "release-images-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;

function setup(manifest?: Manifest) {
  const manifestPath = join(dir, `m${n++}`, "manifest.json");
  if (manifest) saveManifest(manifestPath, manifest);
  const d = new FakeDocker().addImage(id("a"), ["performance-web:local"], { labels: { "org.opencontainers.image.revision": SHA_A }, created: "2026-11-13T23:52:22+07:00" }).addImage(id("1"), ["performance-migrate:local"]);
  d.addContainer("performance-web-1", id("a")).addContainer("performance-cron-1", id("a")).addContainer("momus-web-1", id("9"), "exited");
  d.addImage(id("9"), ["momus-web:local"]);
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { docker: d, manifestPath, now: () => new Date("2026-11-15T09:40:00Z"), out: (s) => out.push(s), err: (s) => err.push(s) };
  return { d, io, out, err, manifestPath, text: () => out.join("\n"), errText: () => err.join("\n") };
}
const rec = (o: Partial<ReleaseRecord> & Pick<ReleaseRecord, "sha" | "imageId">): ReleaseRecord => ({ deployedAt: "2026-11-15T09:00:00Z", status: "deployed", rollbackCommand: "x", ...o });
const mutations = (d: FakeDocker) => d.calls.filter((c) => /^(tag|rmi)/.test(c));

describe("preserve", () => {
  it("--dry-run reads only: no tag, no manifest file, prints the tag it would create", async () => {
    const s = setup();
    expect(await main(["preserve", "--dry-run"], s.io)).toBe(0);
    expect(mutations(s.d)).toEqual([]);
    expect(existsSync(s.manifestPath)).toBe(false);
    expect(s.text()).toMatch(/WOULD CREATE\s+performance-web:release-a1b2c3d-20261113-aaaaaaaaaaaa/);
    expect(s.text()).toMatch(/PRESERVE_TAG=release-a1b2c3d-20261113-aaaaaaaaaaaa \(dry run/);
  });
  it("tags the running web image and the migrate image, records it, and prints the rollback command", async () => {
    const s = setup();
    expect(await main(["preserve"], s.io)).toBe(0);
    expect(s.d.tagsOf(id("a"))).toContain("performance-web:release-a1b2c3d-20261113-aaaaaaaaaaaa");
    expect(s.d.tagsOf(id("1"))).toContain("performance-migrate:release-a1b2c3d-20261113-111111111111");
    expect(s.text()).toMatch(/^PRESERVE_TAG=release-a1b2c3d-20261113-aaaaaaaaaaaa$/m);
    expect(s.text()).toMatch(/ROLLBACK: docker tag performance-web:release-a1b2c3d-20261113-aaaaaaaaaaaa performance-web:local && docker compose .*--no-deps web cron/);
    const m = loadManifest(s.manifestPath);
    expect(m.releases).toHaveLength(1);
    expect(m.releases[0]).toMatchObject({ sha: SHA_A, imageId: id("a"), status: "deployed", tag: "release-a1b2c3d-20261113-aaaaaaaaaaaa" });
  });
  it("is idempotent when run twice for the same image", async () => {
    const s = setup();
    await main(["preserve"], s.io);
    s.d.calls.length = 0;
    expect(await main(["preserve"], s.io)).toBe(0);
    expect(mutations(s.d)).toEqual([]);
    expect(s.text()).toMatch(/EXISTS/);
    expect(loadManifest(s.manifestPath).releases).toHaveLength(1);
  });
  it("REFUSES (exit 1) when the immutable tag already points at another image, and changes nothing", async () => {
    const s = setup();
    s.d.addImage(id("7"), ["performance-web:release-a1b2c3d-20261113-aaaaaaaaaaaa"]);
    const before = JSON.stringify(s.d.images());
    expect(await main(["preserve"], s.io)).toBe(1);
    expect(s.errText()).toMatch(/REFUSED: an immutable release tag already points at a different image/);
    expect(JSON.stringify(s.d.images())).toBe(before);
    expect(mutations(s.d)).toEqual([]);
  });
  it("exits 1 when production is not running (it will not guess which image to preserve)", async () => {
    const s = setup();
    s.d.ctrs = [];
    expect(await main(["preserve"], s.io)).toBe(1);
    expect(s.errText()).toMatch(/does not exist/);
    expect(mutations(s.d)).toEqual([]);
  });
  it("names an unlabelled, unrecorded image release-unknown-... and warns, or takes --sha", async () => {
    const s = setup();
    (s.d.imgs.get(id("a")) as { labels: Record<string, string> }).labels = {};
    expect(await main(["preserve"], s.io)).toBe(0);
    expect(s.errText()).toMatch(/no revision label/);
    expect(s.text()).toMatch(/PRESERVE_TAG=release-unknown-20261113-aaaaaaaaaaaa/);
    const s2 = setup();
    (s2.d.imgs.get(id("a")) as { labels: Record<string, string> }).labels = {};
    expect(await main(["preserve", "--sha", SHA_B], s2.io)).toBe(0);
    expect(s2.text()).toMatch(/PRESERVE_TAG=release-b2c3d4e-/);
    expect(await main(["preserve", "--sha", "not-a-sha"], setup().io)).toBe(1);
  });
});

describe("record", () => {
  it("records a deployed release with the previous tag in its rollback command, and tells how to verify", async () => {
    const s = setup();
    s.d.addImage(id("b"), []);
    s.d.tag(id("b"), "performance-web:local");
    expect(await main(["record", "--status", "deployed", "--sha", SHA_B, "--previous-tag", "release-a1b2c3d-20261113-aaaaaaaaaaaa"], s.io)).toBe(0);
    const r = loadManifest(s.manifestPath).releases[0];
    expect(r).toMatchObject({ sha: SHA_B, imageId: id("b"), status: "deployed", previousTag: "release-a1b2c3d-20261113-aaaaaaaaaaaa", deployedAt: "2026-11-15T09:40:00.000Z" });
    expect(r.rollbackCommand).toContain("docker tag performance-web:release-a1b2c3d-20261113-aaaaaaaaaaaa performance-web:local");
    expect(s.text()).toMatch(/verify --release b2c3d4e --confirmed-by <your name> --yes-verified/);
  });
  it("records a failed deploy, and it can never be verified afterwards", async () => {
    const s = setup();
    s.d.addImage(id("c"), []);
    s.d.tag(id("c"), "performance-web:local");
    expect(await main(["record", "--status", "failed", "--sha", SHA_B], s.io)).toBe(0);
    expect(await main(["verify", "--release", "b2c3d4e", "--confirmed-by", "owner", "--yes-verified"], s.io)).toBe(1);
    expect(s.errText()).toMatch(/failed; it cannot be marked verified/);
  });
  it("will not set 'verified' (only the verify command can), and validates its inputs", async () => {
    const s = setup();
    expect(await main(["record", "--status", "verified", "--sha", SHA_A], s.io)).toBe(1);
    expect(s.errText()).toMatch(/verified is set only by the verify command/);
    expect(await main(["record", "--status", "deployed"], setup().io)).toBe(1);
    expect(await main(["record", "--status", "deployed", "--sha", "zz"], setup().io)).toBe(1);
  });
});

describe("verify (explicit human confirmation)", () => {
  const deployedB = () => manifestWith(rec({ sha: SHA_B, imageId: id("b"), migrateImageId: id("1") }));
  function manifestWith(...r: ReleaseRecord[]): Manifest { return { version: 1, releases: r }; }
  it("refuses without --yes-verified and changes nothing", async () => {
    const s = setup(deployedB());
    s.d.addImage(id("b"), []);
    expect(await main(["verify", "--release", "b2c3d4e", "--confirmed-by", "owner"], s.io)).toBe(1);
    expect(s.errText()).toMatch(/explicit verification confirmation is required/);
    expect(loadManifest(s.manifestPath).releases[0].status).toBe("deployed");
    expect(mutations(s.d)).toEqual([]);
  });
  it("refuses without a name", async () => {
    const s = setup(deployedB());
    s.d.addImage(id("b"), []);
    expect(await main(["verify", "--release", "b2c3d4e", "--yes-verified"], s.io)).toBe(1);
    expect(s.errText()).toMatch(/confirmed-by/);
  });
  it("marks the release verified, records who and when, and tags the new image (web and migrate) immutably", async () => {
    const s = setup(deployedB());
    s.d.addImage(id("b"), []);
    expect(await main(["verify", "--release", "b2c3d4e", "--confirmed-by", "the owner", "--yes-verified"], s.io)).toBe(0);
    const r = loadManifest(s.manifestPath).releases[0];
    expect(r).toMatchObject({ status: "verified", verifiedBy: "the owner", verifiedAt: "2026-11-15T09:40:00.000Z", tag: "release-b2c3d4e-20261115-bbbbbbbbbbbb", migrateTag: "release-b2c3d4e-20261115-111111111111" });
    expect(s.d.tagsOf(id("b"))).toContain("performance-web:release-b2c3d4e-20261115-bbbbbbbbbbbb");
    expect(s.text()).toMatch(/VERIFIED b2c3d4e/);
    expect(s.text()).toMatch(/nothing is removed until 'retain --execute'/);
  });
  it("refuses if the image has been removed from Docker", async () => {
    const s = setup(deployedB());
    expect(await main(["verify", "--release", "b2c3d4e", "--confirmed-by", "owner", "--yes-verified"], s.io)).toBe(1);
    expect(s.errText()).toMatch(/not present in Docker/);
  });
});

describe("retain and cleanup default to dry-run", () => {
  function many() {
    const releases: ReleaseRecord[] = [];
    const s = setup();
    ["b", "c", "d", "e", "f"].forEach((l, i) => {
      const sha = `${i + 1}`.repeat(7);
      const tag = `release-${sha}-2026111${i}-${id(l).slice(7, 19)}`;
      s.d.addImage(id(l), [`performance-web:${tag}`]);
      releases.push(rec({ sha, imageId: id(l), deployedAt: `2026-11-1${i}T09:00:00Z`, status: "verified", verifiedBy: "owner", tag }));
    });
    saveManifest(s.manifestPath, { version: 1, releases });
    for (const c of s.d.ctrs) if (c.name.startsWith("performance-")) c.imageId = id("f");
    s.d.imgs.get(id("f"))?.tags.add("performance-web:local");
    return s;
  }
  it("retain without --execute removes nothing; with --execute it removes release TAGS only", async () => {
    const s = many();
    expect(await main(["retain"], s.io)).toBe(0);
    expect(mutations(s.d)).toEqual([]);
    expect(s.text()).toMatch(/dry run: 2 tag\(s\) removable/);
    expect(await main(["retain", "--execute"], s.io)).toBe(0);
    expect(s.d.calls.filter((c) => c.startsWith("rmi "))).toEqual(["rmi performance-web:release-1111111-20261110-bbbbbbbbbbbb", "rmi performance-web:release-2222222-20261111-cccccccccccc"]);
    expect(s.d.imgs.has(id("9"))).toBe(true); // Momus untouched
    expect(s.d.imgs.has(id("d")) && s.d.imgs.has(id("e")) && s.d.imgs.has(id("f"))).toBe(true);
  });
  it("retain --keep validates its argument", async () => {
    expect(await main(["retain", "--keep", "0"], many().io)).toBe(1);
    expect(await main(["retain", "--keep", "abc"], many().io)).toBe(1);
  });
  it("cleanup without --execute deletes nothing and exits 2 when anything is refused; --execute deletes only the provable ids", async () => {
    const s = setup();
    s.d.imgs.get(id("1"))!.layers = ["L1", "L2", "L3", "L4"];
    s.d.addImage(id("c"), [], { layers: ["L1", "L2", "L3", "B"], history: "RUN next build" });
    s.d.addImage(id("d"), [], { layers: ["Z1"], history: "RUN unrelated" });
    const ids = `${id("c").slice(7, 25)},${id("d").slice(7, 25)},${id("a").slice(7, 25)}`;
    expect(await main(["cleanup", "--ids", ids], s.io)).toBe(2);
    expect(mutations(s.d)).toEqual([]);
    expect(s.text()).toMatch(/WOULD DELETE\s+cccccccccccc/);
    expect(s.text()).toMatch(/REFUSE\s+dddddddddddd: Performance origin not proven/);
    expect(s.text()).toMatch(/REFUSE\s+aaaaaaaaaaaa: tagged/);
    expect(await main(["cleanup", "--ids", ids, "--execute"], s.io)).toBe(2);
    expect(s.d.calls.filter((c) => c.startsWith("rmi"))).toEqual(["rmi cccccc"]);
    expect(s.d.imgs.has(id("d")) && s.d.imgs.has(id("a"))).toBe(true);
  });
  it("cleanup with no ids is refused (no patterns, no daemon-wide behaviour)", async () => {
    const s = setup();
    expect(await main(["cleanup", "--execute"], s.io)).toBe(2);
    expect(mutations(s.d)).toEqual([]);
    expect(s.text()).toMatch(/explicit ids only/);
  });
});

describe("hold, status and argument handling", () => {
  it("holds and unholds a release; status lists releases, tags and running images", async () => {
    const s = setup({ version: 1, releases: [rec({ sha: SHA_A, imageId: id("a"), status: "verified", verifiedBy: "owner" })] });
    expect(await main(["hold", "--release", "a1b2c3d", "--reason", "incident 7"], s.io)).toBe(0);
    expect(loadManifest(s.manifestPath).releases[0].hold).toBe("incident 7");
    expect(await main(["status"], s.io)).toBe(0);
    expect(s.text()).toMatch(/a1b2c3d verified\s+image aaaaaaaaaaaa.*HOLD: incident 7/);
    expect(s.text()).toMatch(/running: performance-web-1=aaaaaaaaaaaa performance-cron-1=aaaaaaaaaaaa/);
    expect(await main(["unhold", "--release", "a1b2c3d"], s.io)).toBe(0);
    expect(loadManifest(s.manifestPath).releases[0].hold).toBeUndefined();
    expect(await main(["hold", "--release", "a1b2c3d", "--reason", "x"], s.io)).toBe(1);
  });
  it("unknown command or flag exits 2 with usage; no command prints usage", async () => {
    const s = setup();
    expect(await main(["explode"], s.io)).toBe(2);
    expect(await main(["retain", "--force"], s.io)).toBe(2);
    expect(await main([], s.io)).toBe(2);
    expect(await main(["--help"], s.io)).toBe(0);
    expect(mutations(s.d)).toEqual([]);
  });
});

describe("manifest file", () => {
  it("is written atomically, private (mode 600) and round-trips", () => {
    const p = join(dir, "io", "manifest.json");
    saveManifest(p, { version: 1, releases: [rec({ sha: SHA_A, imageId: id("a") })] });
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(loadManifest(p).releases[0].sha).toBe(SHA_A);
    expect(existsSync(`${p}.${process.pid}.tmp`)).toBe(false);
    expect(loadManifest(join(dir, "nope.json"))).toEqual(emptyManifest());
  });
  it("a corrupted manifest is an error, never silently treated as empty", async () => {
    const s = setup();
    mkdirSync(join(s.manifestPath, ".."), { recursive: true });
    writeFileSync(s.manifestPath, "{ not json");
    expect(await main(["status"], s.io)).toBe(1);
    expect(s.errText()).toMatch(/ERROR/);
  });
});

describe("the real CLI against a fake `docker` executable (process boundary)", () => {
  // Emits Docker's real output shapes (images --format json, image inspect, ps, inspect) from a state file, and logs every call.
  const FAKE = `#!/usr/bin/env node
const fs = require("fs");
const S = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, "utf8"));
const a = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, a.join(" ") + "\\n");
const rows = (dangling) => S.images.filter((i) => (dangling ? i.tags.length === 0 : true)).flatMap((i) => i.tags.length ? i.tags.map((t) => { const k = t.lastIndexOf(":"); return { ID: i.id, Repository: t.slice(0, k), Tag: t.slice(k + 1) }; }) : [{ ID: i.id, Repository: "<none>", Tag: "<none>" }]);
if (a[0] === "images" && a.includes("--filter")) console.log(rows(true).map((r) => JSON.stringify(r)).join("\\n"));
else if (a[0] === "images") console.log(rows(false).filter((r) => r.Repository !== "<none>").map((r) => JSON.stringify(r)).join("\\n"));
else if (a[0] === "image" && a[1] === "inspect") console.log(JSON.stringify(a.slice(2).map((id) => { const i = S.images.find((x) => x.id === id); return { Id: i.id, Created: i.created, Size: 111794723, RepoTags: i.tags, Config: { Labels: i.labels || null }, RootFS: { Layers: i.layers || [] } }; })));
else if (a[0] === "ps") console.log(S.containers.map((c) => c.id).join("\\n"));
else if (a[0] === "inspect") console.log(JSON.stringify(a.slice(1).map((id) => { const c = S.containers.find((x) => x.id === id); return { Id: c.id, Name: "/" + c.name, Image: c.image, State: { Status: c.state } }; })));
else if (a[0] === "history") console.log(S.images.find((x) => x.id === a[a.length - 1]).history || "");
else if (a[0] === "tag") { const i = S.images.find((x) => x.id === a[1]); if (!i.tags.includes(a[2])) i.tags.push(a[2]); fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(S)); }
else if (a[0] === "rmi") { const k = S.images.findIndex((x) => x.id === a[1]); if (k >= 0) S.images.splice(k, 1); fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(S)); }
else { console.error("unexpected docker call: " + a.join(" ")); process.exit(9); }
`;
  const long = (c: string) => id(c);
  function sandbox() {
    const root = mkdtempSync(join(dir, "fake-"));
    const bin = join(root, "docker");
    writeFileSync(bin, FAKE);
    chmodSync(bin, 0o755);
    const state = {
      images: [
        { id: long("a"), tags: ["performance-web:local"], created: "2026-11-13T23:52:22.38938222+07:00", labels: { "org.opencontainers.image.revision": SHA_A }, layers: ["W1"] },
        { id: long("1"), tags: ["performance-migrate:local"], created: "2026-11-13T23:50:46+07:00", labels: null, layers: ["L1", "L2", "L3", "L4"] },
        { id: long("c"), tags: [], created: "2026-11-13T23:52:12+07:00", labels: null, layers: ["L1", "L2", "L3", "B1"], history: "RUN npx next build" },
      ],
      containers: [
        { id: "w1", name: "performance-web-1", image: long("a"), state: "running" },
        { id: "c1", name: "performance-cron-1", image: long("a"), state: "running" },
      ],
    };
    writeFileSync(join(root, "state.json"), JSON.stringify(state));
    const env = { ...process.env, PERFORMANCE_DOCKER_BIN: bin, FAKE_STATE: join(root, "state.json"), FAKE_LOG: join(root, "calls.log"), PERFORMANCE_RELEASE_MANIFEST: join(root, "manifest.json") };
    const run = (...args: string[]) => spawnSync("npx", ["tsx", "scripts/release/images.ts", ...args], { env, encoding: "utf8", cwd: process.cwd(), timeout: 60_000 });
    const calls = () => (existsSync(join(root, "calls.log")) ? readFileSync(join(root, "calls.log"), "utf8").split("\n").filter(Boolean) : []);
    return { run, calls, manifest: join(root, "manifest.json") };
  }
  const MUTATING = /^(tag|rmi)\b/;

  beforeEach(() => undefined);
  it("status, preserve --dry-run, retain and cleanup (dry-run) issue READ-ONLY docker calls only", () => {
    const sb = sandbox();
    expect(sb.run("status").status).toBe(0);
    const p = sb.run("preserve", "--dry-run");
    expect(p.status, p.stderr).toBe(0);
    expect(p.stdout).toMatch(/PRESERVE_TAG=release-a1b2c3d-20261113-aaaaaaaaaaaa \(dry run/);
    expect(sb.run("retain").status).toBe(0);
    const c = sb.run("cleanup", "--ids", long("c").slice(7, 25));
    expect(c.status, c.stderr).toBe(0);
    expect(c.stdout).toMatch(/WOULD DELETE\s+cccccccccccc/);
    expect(sb.calls().filter((x) => MUTATING.test(x))).toEqual([]);
    expect(existsSync(sb.manifest)).toBe(false);
  });
  it("a real preserve calls `docker tag <full id> <repo:release-tag>` exactly for the web and migrate images", () => {
    const sb = sandbox();
    const r = sb.run("preserve");
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const tags = sb.calls().filter((x) => MUTATING.test(x));
    expect(tags).toEqual([`tag ${long("a")} performance-web:release-a1b2c3d-20261113-aaaaaaaaaaaa`, `tag ${long("1")} performance-migrate:release-a1b2c3d-20261113-111111111111`]);
    expect(JSON.parse(readFileSync(sb.manifest, "utf8")).releases[0].sha).toBe(SHA_A);
  });
  it("cleanup --execute deletes exactly the proved id by its full id and never uses prune or force", () => {
    const sb = sandbox();
    const r = sb.run("cleanup", "--ids", long("c").slice(7, 25), "--execute");
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(sb.calls().filter((x) => MUTATING.test(x))).toEqual([`rmi ${long("c")}`]);
    const all = sb.calls().join("\n");
    expect(all).not.toMatch(/prune|--force|\s-f(\s|$)|system|volume|builder/);
  });
});
