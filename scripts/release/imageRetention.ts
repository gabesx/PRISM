/**
 * Release-image retention for the self-hosted Performance stack.
 *
 * Pure planning/validation logic plus a small `DockerApi` interface, so every rule is unit-testable without a Docker daemon.
 * The CLI (images.ts) wires it to the real `docker`. Design rules, in order of importance:
 *
 *   1. Rollback first. The image that is running is tagged with an immutable, unique `release-<sha7>-<yyyymmdd>-<id12>` tag BEFORE a deploy
 *      changes anything, and an existing tag is never moved to another image (a collision is an error, not an overwrite).
 *   2. Nothing is ever deleted that a container (running OR stopped) references, that is running, that is the rollback pointer
 *      (`performance-web:previous`), that carries a legacy/manual rollback tag, or that the manifest marks as held.
 *   3. Retention only ever removes `release-*` TAGS of the two Performance service repos. It never touches other repositories
 *      (Momus, shared infrastructure, base images), never prunes, never uses -f, never touches volumes.
 *   4. A release only counts as verified after an explicit human confirmation.
 *   5. Dry-run is the default everywhere.
 */

export const WEB_REPO = "performance-web";
export const MIGRATE_REPO = "performance-migrate";
export const SERVICE_REPOS: readonly string[] = [WEB_REPO, MIGRATE_REPO];
export const RELEASE_TAG_PREFIX = "release-";
export const REVISION_LABEL = "org.opencontainers.image.revision";
export const DEFAULT_KEEP_VERIFIED = 3;

export type ImageRow = { id: string; tags: string[]; created: string; sizeBytes: number; labels: Record<string, string> };
export type ContainerRow = { id: string; name: string; imageId: string; state: string };
export type ReleaseStatus = "deployed" | "verified" | "failed" | "rolled_back";
export type ReleaseRecord = {
  sha: string;
  imageId: string;
  migrateImageId?: string;
  deployedAt: string;
  status: ReleaseStatus;
  tag?: string;
  migrateTag?: string;
  verifiedAt?: string;
  verifiedBy?: string;
  hold?: string;
  previousImageId?: string;
  previousTag?: string;
  rollbackCommand: string;
  note?: string;
};
export type Manifest = { version: 1; releases: ReleaseRecord[] };

/** Everything the planners need from Docker. The real implementation shells out; tests use an in-memory fake. */
export interface DockerApi {
  images(): ImageRow[];
  containers(): ContainerRow[];
  layers(imageId: string): string[];
  historyText(imageId: string): string;
  tag(imageId: string, ref: string): void;
  /** `docker rmi <repo:tag>`: removes the tag (and the image only if it was the last reference and nothing uses it). Never forced. */
  removeTag(ref: string): void;
  /** `docker rmi <id>` of an UNTAGGED image. Never forced. */
  removeImageById(imageId: string): void;
}

// ---------------------------------------------------------------------------------------------------------------- identifiers

const SHA_RE = /^[0-9a-f]{7,40}$/;
const DATE_RE = /^\d{8}$/;
const IMAGE_ID_RE = /^sha256:[0-9a-f]{64}$/;

export const shortId = (id: string): string => id.replace(/^sha256:/, "").slice(0, 12);
export const isImageId = (id: string): boolean => IMAGE_ID_RE.test(id);
export const isSha = (s: string): boolean => SHA_RE.test(s);

/** `YYYYMMDD` (UTC) of an ISO timestamp. */
export function dateStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`not a timestamp: ${iso}`);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

/**
 * The immutable tag for one release image: release-<sha7>-<yyyymmdd>-<image id12>. The image id makes it unique even when the same commit is
 * rebuilt and deployed twice on one day, so a name collision can only ever mean "this exact image is already tagged".
 */
export function releaseTag(sha: string | null, date: string, imageId: string): string {
  if (sha !== null && !SHA_RE.test(sha)) throw new Error(`not a commit SHA: ${sha}`);
  if (!DATE_RE.test(date)) throw new Error(`not a YYYYMMDD date: ${date}`);
  if (!IMAGE_ID_RE.test(imageId)) throw new Error(`not a full image id: ${imageId}`);
  return `${RELEASE_TAG_PREFIX}${sha ? sha.slice(0, 7) : "unknown"}-${date}-${shortId(imageId)}`;
}

export function parseRef(ref: string): { repo: string; tag: string } {
  const i = ref.lastIndexOf(":");
  if (i <= 0 || i === ref.length - 1) throw new Error(`not a repo:tag reference: ${ref}`);
  return { repo: ref.slice(0, i), tag: ref.slice(i + 1) };
}

/** repo:tag -> image id, for every tagged image. */
export function refMap(images: ImageRow[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const img of images) for (const t of img.tags) m.set(t, img.id);
  return m;
}

// ----------------------------------------------------------------------------------------------------- running images / revision

export function runningServiceImage(containers: ContainerRow[], name: string): string {
  const c = containers.find((x) => x.name === name);
  if (!c) throw new Error(`container ${name} does not exist`);
  if (c.state !== "running") throw new Error(`container ${name} is not running (${c.state}); refusing to guess which image is in production`);
  return c.imageId;
}

/** web and cron should share one image; a mismatch is reported (a deploy recreates both). */
export function currentServiceImages(containers: ContainerRow[]): { web: string; cron?: string; mismatch: boolean } {
  const web = runningServiceImage(containers, "performance-web-1");
  const cron = containers.find((x) => x.name === "performance-cron-1" && x.state === "running")?.imageId;
  return { web, cron, mismatch: cron !== undefined && cron !== web };
}

/** The commit an image was built from: its revision label if it has one, else what the manifest recorded for that image id, else unknown. */
export function revisionOf(image: ImageRow | undefined, manifest: Manifest, imageId: string): string | null {
  const label = image?.labels[REVISION_LABEL]?.toLowerCase();
  if (label && SHA_RE.test(label)) return label;
  const rec = [...manifest.releases].reverse().find((r) => r.imageId === imageId);
  return rec ? rec.sha : null;
}

// ----------------------------------------------------------------------------------------------------------------- preserving

export type PreserveAction = { ref: string; imageId: string; action: "create" | "exists" | "conflict"; existingImageId?: string };
export type PreservePlan = { webTag: string; migrateTag?: string; actions: PreserveAction[]; ok: boolean };

export function planPreserve(o: { webImageId: string; migrateImageId?: string; sha: string | null; date: string }, images: ImageRow[]): PreservePlan {
  const refs = refMap(images);
  const known = new Set(images.map((i) => i.id));
  const wanted: { repo: string; imageId: string }[] = [{ repo: WEB_REPO, imageId: o.webImageId }];
  if (o.migrateImageId) wanted.push({ repo: MIGRATE_REPO, imageId: o.migrateImageId });
  const actions: PreserveAction[] = [];
  let webTag = "";
  let migrateTag: string | undefined;
  for (const w of wanted) {
    if (!known.has(w.imageId)) throw new Error(`image ${shortId(w.imageId)} is not present in Docker; nothing to preserve`);
    const tag = releaseTag(o.sha, o.date, w.imageId);
    const ref = `${w.repo}:${tag}`;
    if (w.repo === WEB_REPO) webTag = tag; else migrateTag = tag;
    const existing = refs.get(ref);
    if (existing === undefined) actions.push({ ref, imageId: w.imageId, action: "create" });
    else if (existing === w.imageId) actions.push({ ref, imageId: w.imageId, action: "exists" });
    else actions.push({ ref, imageId: w.imageId, action: "conflict", existingImageId: existing });
  }
  return { webTag, migrateTag, actions, ok: actions.every((a) => a.action !== "conflict") };
}

/** All-or-nothing: a conflict aborts before any tag is created; every created tag is read back and verified. */
export function applyPreserve(docker: DockerApi, plan: PreservePlan): void {
  if (!plan.ok) {
    const bad = plan.actions.filter((a) => a.action === "conflict").map((a) => `${a.ref} already points at ${shortId(a.existingImageId ?? "?")}, not ${shortId(a.imageId)}`);
    throw new Error(`refusing to overwrite an immutable release tag: ${bad.join("; ")}`);
  }
  const present = new Set(docker.images().map((i) => i.id));
  for (const a of plan.actions) if (!present.has(a.imageId)) throw new Error(`image ${shortId(a.imageId)} disappeared before it could be tagged`);
  for (const a of plan.actions) if (a.action === "create") docker.tag(a.imageId, a.ref);
  const after = refMap(docker.images());
  for (const a of plan.actions) if (after.get(a.ref) !== a.imageId) throw new Error(`tag ${a.ref} was not created as expected (points at ${after.get(a.ref) ? shortId(after.get(a.ref) as string) : "nothing"})`);
}

// ------------------------------------------------------------------------------------------------------------------ manifest

export const emptyManifest = (): Manifest => ({ version: 1, releases: [] });

export function parseManifest(text: string): Manifest {
  const m = JSON.parse(text) as Manifest;
  if (m.version !== 1 || !Array.isArray(m.releases)) throw new Error("unrecognised release manifest format");
  for (const r of m.releases) {
    if (!isSha(r.sha) || !isImageId(r.imageId) || !["deployed", "verified", "failed", "rolled_back"].includes(r.status) || typeof r.deployedAt !== "string") {
      throw new Error(`invalid release record in the manifest: ${JSON.stringify(r).slice(0, 120)}`);
    }
  }
  return m;
}

const TRANSITIONS: Record<ReleaseStatus, ReleaseStatus[]> = {
  deployed: ["deployed", "verified", "failed", "rolled_back"],
  verified: ["verified", "rolled_back"],
  failed: ["failed"],
  rolled_back: ["rolled_back"],
};

/** Adds a release, or updates the one with the same sha + image id. Status changes must follow TRANSITIONS; nothing is ever removed. */
export function upsertRelease(m: Manifest, rec: ReleaseRecord): Manifest {
  if (!isSha(rec.sha)) throw new Error(`not a commit SHA: ${rec.sha}`);
  if (!isImageId(rec.imageId)) throw new Error(`not a full image id: ${rec.imageId}`);
  const i = m.releases.findIndex((r) => r.sha === rec.sha && r.imageId === rec.imageId);
  if (i === -1) return { ...m, releases: [...m.releases, rec] };
  const cur = m.releases[i];
  if (!TRANSITIONS[cur.status].includes(rec.status)) throw new Error(`release ${rec.sha.slice(0, 7)} (${shortId(rec.imageId)}) is ${cur.status}; it cannot become ${rec.status}`);
  const merged: ReleaseRecord = { ...cur, ...rec, verifiedAt: cur.verifiedAt ?? rec.verifiedAt, verifiedBy: cur.verifiedBy ?? rec.verifiedBy, hold: cur.hold ?? rec.hold };
  const releases = m.releases.slice();
  releases[i] = merged;
  return { ...m, releases };
}

/** A selector is a release tag, a commit SHA prefix (>= 7 hex), or an image id prefix (>= 12 hex). Ambiguity is an error. */
export function findRelease(m: Manifest, selector: string): ReleaseRecord {
  const s = selector.trim().toLowerCase();
  const hits = m.releases.filter(
    (r) =>
      r.tag === selector.trim() ||
      r.migrateTag === selector.trim() ||
      (s.length >= 7 && /^[0-9a-f]+$/.test(s) && r.sha.startsWith(s)) ||
      (s.length >= 12 && /^[0-9a-f]+$/.test(s) && r.imageId.replace(/^sha256:/, "").startsWith(s)),
  );
  if (hits.length === 0) throw new Error(`no release in the manifest matches "${selector}"`);
  if (hits.length > 1) {
    const open = hits.filter((r) => r.status === "deployed" || r.status === "verified");
    if (open.length === 1) return open[0];
    throw new Error(`"${selector}" matches ${hits.length} releases (${hits.map((r) => `${r.sha.slice(0, 7)}/${shortId(r.imageId)}`).join(", ")}); use the image id`);
  }
  return hits[0];
}

/** Marks a release verified. Requires an explicit human confirmation and a name; a failed or rolled-back release cannot be verified. */
export function verifyRelease(m: Manifest, selector: string, o: { confirmed: boolean; by: string; now: Date }): { manifest: Manifest; record: ReleaseRecord } {
  if (o.confirmed !== true) throw new Error("explicit verification confirmation is required (pass --yes-verified after the authenticated verification has passed)");
  if (!o.by || o.by.trim().length < 2) throw new Error("--confirmed-by <name> is required");
  const rec = findRelease(m, selector);
  if (rec.status === "failed" || rec.status === "rolled_back") throw new Error(`release ${rec.sha.slice(0, 7)} is ${rec.status}; it cannot be marked verified`);
  const updated: ReleaseRecord = { ...rec, status: "verified", verifiedAt: rec.verifiedAt ?? o.now.toISOString(), verifiedBy: rec.verifiedBy ?? o.by.trim() };
  const releases = m.releases.map((r) => (r === rec ? updated : r));
  return { manifest: { ...m, releases }, record: updated };
}

export function setHold(m: Manifest, selector: string, reason: string | null): Manifest {
  const rec = findRelease(m, selector);
  if (reason !== null && reason.trim().length < 3) throw new Error("a hold needs a reason");
  const updated: ReleaseRecord = { ...rec };
  if (reason === null) delete updated.hold; else updated.hold = reason.trim();
  return { ...m, releases: m.releases.map((r) => (r === rec ? updated : r)) };
}

// ---------------------------------------------------------------------------------------------------------------- retention

export type RetentionPlan = {
  keep: { ref: string; imageId: string; reasons: string[] }[];
  remove: { ref: string; imageId: string; reason: string; deletesImage: boolean }[];
  blocked: { ref: string; imageId: string; reason: string }[];
};

const isReleaseRef = (ref: string): boolean => {
  const { repo, tag } = parseRef(ref);
  return SERVICE_REPOS.includes(repo) && tag.startsWith(RELEASE_TAG_PREFIX);
};

/**
 * Which `release-*` tags to keep: the N most recent VERIFIED releases, the current (most recent non-failed) release, anything running, the
 * `performance-web:previous` rollback pointer and the `:local` images, and every held release. Everything else is removable, unless a container
 * (running or stopped) references the image, in which case it is blocked. Only tags are planned for removal; images are never targeted directly.
 *
 * Fail-safe: a missing or empty manifest must never authorise a deletion. With NO verified release recorded nothing is removable, and a release
 * tag whose image the manifest does not know (a manual tag, a lost record) is never removed automatically.
 */
export function planRetention(o: { manifest: Manifest; images: ImageRow[]; containers: ContainerRow[]; keepVerified?: number }): RetentionPlan {
  const keepN = o.keepVerified ?? DEFAULT_KEEP_VERIFIED;
  if (!Number.isInteger(keepN) || keepN < 1) throw new Error("keep must be a whole number >= 1");
  const refs = refMap(o.images);
  const byDeployed = (a: ReleaseRecord, b: ReleaseRecord) => new Date(b.deployedAt).getTime() - new Date(a.deployedAt).getTime();
  const reasons = new Map<string, Set<string>>(); // imageId -> why it is protected
  const protect = (id: string | undefined, why: string) => {
    if (!id) return;
    if (!reasons.has(id)) reasons.set(id, new Set());
    reasons.get(id)?.add(why);
  };

  for (const c of o.containers) if (c.state === "running") protect(c.imageId, `used by running container ${c.name}`);
  for (const ref of ["performance-web:previous", "performance-web:local", "performance-migrate:local"]) protect(refs.get(ref), `${ref} (active rollback target / current)`);

  const verified = o.manifest.releases.filter((r) => r.status === "verified").sort(byDeployed).slice(0, keepN);
  verified.forEach((r, i) => { protect(r.imageId, `one of the ${keepN} most recent verified releases (#${i + 1}, ${r.sha.slice(0, 7)})`); protect(r.migrateImageId, `migrate image of verified release ${r.sha.slice(0, 7)}`); });
  const current = o.manifest.releases.filter((r) => r.status === "deployed" || r.status === "verified").sort(byDeployed)[0];
  if (current) { protect(current.imageId, `the current release (${current.sha.slice(0, 7)})`); protect(current.migrateImageId, `migrate image of the current release`); }
  for (const r of o.manifest.releases) if (r.hold) { protect(r.imageId, `held: ${r.hold}`); protect(r.migrateImageId, `held: ${r.hold}`); }

  const containersByImage = new Map<string, ContainerRow[]>();
  for (const c of o.containers) containersByImage.set(c.imageId, [...(containersByImage.get(c.imageId) ?? []), c]);
  const tagsByImage = new Map<string, string[]>();
  for (const img of o.images) tagsByImage.set(img.id, img.tags);

  const plan: RetentionPlan = { keep: [], remove: [], blocked: [] };
  const releaseRefs = [...refs.keys()].filter(isReleaseRef).sort();
  const noVerified = !o.manifest.releases.some((r) => r.status === "verified");
  const known = new Set(o.manifest.releases.flatMap((r) => [r.imageId, r.migrateImageId ?? ""]));
  for (const ref of releaseRefs) {
    const id = refs.get(ref) as string;
    const why = reasons.get(id);
    if (why && why.size > 0) { plan.keep.push({ ref, imageId: id, reasons: [...why] }); continue; }
    if (noVerified) { plan.keep.push({ ref, imageId: id, reasons: ["no verified release is recorded in the manifest: nothing is removed until at least one release has been verified"] }); continue; }
    if (!known.has(id)) { plan.keep.push({ ref, imageId: id, reasons: ["not recorded in the release manifest (manual or unmanaged tag): never removed automatically"] }); continue; }
    const users = containersByImage.get(id) ?? [];
    if (users.length > 0) { plan.blocked.push({ ref, imageId: id, reason: `referenced by ${users.length} container(s) (${users.slice(0, 3).map((c) => `${c.name}:${c.state}`).join(", ")}); never removed` }); continue; }
    const others = (tagsByImage.get(id) ?? []).filter((t) => t !== ref);
    plan.remove.push({ ref, imageId: id, reason: "outside the retention policy (not verified-recent, current, running, held or the rollback pointer)", deletesImage: others.length === 0 });
  }
  return plan;
}

/** Applies a retention plan: removes TAGS only, re-checking every one against fresh container state first. */
export function applyRetention(docker: DockerApi, plan: RetentionPlan): { removed: string[]; skipped: { ref: string; reason: string }[] } {
  const removed: string[] = [];
  const skipped: { ref: string; reason: string }[] = [];
  for (const r of plan.remove) {
    if (!isReleaseRef(r.ref)) { skipped.push({ ref: r.ref, reason: "not a release tag" }); continue; }
    const users = docker.containers().filter((c) => c.imageId === r.imageId);
    if (users.length > 0) { skipped.push({ ref: r.ref, reason: `a container now references it (${users[0].name})` }); continue; }
    const live = refMap(docker.images()).get(r.ref);
    if (live !== r.imageId) { skipped.push({ ref: r.ref, reason: "the tag no longer points at the planned image" }); continue; }
    docker.removeTag(r.ref);
    removed.push(r.ref);
  }
  return { removed, skipped };
}

// ------------------------------------------------------------------------------------------------------------------ cleanup

const sharedPrefix = (a: string[], b: string[]): number => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};
const BUILD_HINTS = [/prisma generate/i, /next build/i, /prisma migrate deploy/i];

/** Evidence that an untagged image is a Performance build stage: it shares >= 3 base layers with a Performance image, carries its build steps, and is not Momus's. */
export function provesPerformanceOrigin(o: { layers: string[]; performanceLayerSets: string[][]; momusLayerSets: string[][]; history: string }): { ok: boolean; why: string } {
  const perf = Math.max(0, ...o.performanceLayerSets.map((l) => sharedPrefix(o.layers, l)));
  const momus = Math.max(0, ...o.momusLayerSets.map((l) => sharedPrefix(o.layers, l)));
  const hints = BUILD_HINTS.filter((h) => h.test(o.history)).length;
  const ok = perf >= 3 && hints >= 1 && momus < 3;
  return { ok, why: `shares ${perf} base layer(s) with Performance images and ${momus} with Momus images; ${hints} Performance build-step marker(s)` };
}

export type CleanupDecision = { id: string; action: "delete" | "refuse"; reason: string };

/** Explicit image ids only. An id is deletable only if it is untagged, referenced by no container, not in the manifest, and provably a Performance build stage. */
export function planCleanup(o: { ids: string[]; images: ImageRow[]; containers: ContainerRow[]; manifest: Manifest; provenance: (imageId: string) => { ok: boolean; why: string } }): CleanupDecision[] {
  if (o.ids.length === 0) return [{ id: "(none)", action: "refuse", reason: "no image ids given: cleanup works on explicit ids only, never on patterns or daemon-wide" }];
  const inManifest = new Set(o.manifest.releases.flatMap((r) => [r.imageId, r.migrateImageId ?? ""]));
  return o.ids.map((raw): CleanupDecision => {
    const want = raw.replace(/^sha256:/, "").toLowerCase();
    const matches = want.length >= 12 && /^[0-9a-f]+$/.test(want) ? o.images.filter((i) => i.id.replace(/^sha256:/, "").startsWith(want)) : [];
    if (matches.length !== 1) return { id: raw, action: "refuse", reason: matches.length === 0 ? "no image with that id (give at least 12 hex characters)" : "ambiguous id" };
    const img = matches[0];
    if (img.tags.length > 0) return { id: img.id, action: "refuse", reason: `tagged (${img.tags.join(", ")}): not an untagged build stage; release tags are handled by retention` };
    const users = o.containers.filter((c) => c.imageId === img.id);
    if (users.length > 0) return { id: img.id, action: "refuse", reason: `referenced by ${users.length} container(s) (${users.slice(0, 3).map((c) => `${c.name}:${c.state}`).join(", ")})` };
    if (inManifest.has(img.id)) return { id: img.id, action: "refuse", reason: "recorded in the release manifest" };
    const p = o.provenance(img.id);
    if (!p.ok) return { id: img.id, action: "refuse", reason: `Performance origin not proven (${p.why})` };
    return { id: img.id, action: "delete", reason: `untagged, unreferenced, ${p.why}` };
  });
}

/** Deletes only the ids that are still deletable at the moment of deletion (state is re-read per image), by id, never forced, never a prune. */
export function applyCleanup(docker: DockerApi, o: { ids: string[]; manifest: Manifest; provenance: (imageId: string) => { ok: boolean; why: string } }): { deleted: string[]; refused: CleanupDecision[] } {
  const deleted: string[] = [];
  const refused: CleanupDecision[] = [];
  for (const id of o.ids) {
    const d = planCleanup({ ids: [id], images: docker.images(), containers: docker.containers(), manifest: o.manifest, provenance: o.provenance })[0];
    if (d.action === "delete") { docker.removeImageById(d.id); deleted.push(d.id); } else refused.push(d);
  }
  return { deleted, refused };
}
