import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  MIGRATE_REPO,
  WEB_REPO,
  applyCleanup,
  applyPreserve,
  applyRetention,
  currentServiceImages,
  dateStamp,
  emptyManifest,
  findRelease,
  isSha,
  parseManifest,
  planCleanup,
  planPreserve,
  planRetention,
  provesPerformanceOrigin,
  refMap,
  revisionOf,
  setHold,
  shortId,
  upsertRelease,
  verifyRelease,
  type ContainerRow,
  type DockerApi,
  type ImageRow,
  type Manifest,
  type ReleaseRecord,
  type ReleaseStatus,
} from "./imageRetention";

/** The command line behind `docker/deploy.sh`'s image preservation, the release manifest, retention and explicit-id cleanup. Dry-run by default. */

export const defaultManifestPath = (): string => process.env.PERFORMANCE_RELEASE_MANIFEST || join(homedir(), ".local/state/performance-releases/manifest.json");

// ------------------------------------------------------------------------------------------------------------- real docker

type DockerJson = { ID: string; Repository: string; Tag: string };
const jsonLines = <T>(text: string): T[] => text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as T);
const chunks = <T>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export function realDocker(bin: string = process.env.PERFORMANCE_DOCKER_BIN || "docker"): DockerApi {
  const run = (args: string[]): string => execFileSync(bin, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  const inspectImages = (ids: string[]): Record<string, unknown>[] => chunks(ids, 40).flatMap((c) => JSON.parse(run(["image", "inspect", ...c])) as Record<string, unknown>[]);
  return {
    images(): ImageRow[] {
      // A plain `docker images` does not list untagged images on this image store: ask for them explicitly.
      const rows = [...jsonLines<DockerJson>(run(["images", "--no-trunc", "--format", "{{json .}}"])), ...jsonLines<DockerJson>(run(["images", "--no-trunc", "--filter", "dangling=true", "--format", "{{json .}}"]))];
      const tagsById = new Map<string, Set<string>>();
      for (const r of rows) {
        if (!tagsById.has(r.ID)) tagsById.set(r.ID, new Set());
        if (r.Repository !== "<none>" && r.Tag !== "<none>") tagsById.get(r.ID)?.add(`${r.Repository}:${r.Tag}`);
      }
      return inspectImages([...tagsById.keys()]).map((d) => ({
        id: d.Id as string,
        tags: [...(tagsById.get(d.Id as string) ?? [])].sort(),
        created: d.Created as string,
        sizeBytes: d.Size as number,
        labels: ((d.Config as { Labels?: Record<string, string> | null } | undefined)?.Labels ?? {}) as Record<string, string>,
      }));
    },
    containers(): ContainerRow[] {
      const ids = run(["ps", "-aq", "--no-trunc"]).split("\n").filter(Boolean);
      return chunks(ids, 50).flatMap((c) =>
        (JSON.parse(run(["inspect", ...c])) as { Id: string; Name: string; Image: string; State: { Status: string } }[]).map((d) => ({ id: d.Id.slice(0, 12), name: d.Name.replace(/^\//, ""), imageId: d.Image, state: d.State.Status })),
      );
    },
    layers: (id) => ((inspectImages([id])[0]?.RootFS as { Layers?: string[] } | undefined)?.Layers ?? []),
    historyText: (id) => run(["history", "--no-trunc", "--format", "{{.CreatedBy}}", id]),
    tag: (id, ref) => void run(["tag", id, ref]),
    removeTag: (ref) => void run(["rmi", ref]),
    removeImageById: (id) => void run(["rmi", id]),
  };
}

// --------------------------------------------------------------------------------------------------------------- manifest IO

export function loadManifest(path: string): Manifest {
  return existsSync(path) ? parseManifest(readFileSync(path, "utf8")) : emptyManifest();
}
/** Atomic write (temp file + rename), private to the owner. */
export function saveManifest(path: string, m: Manifest): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(m, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

// --------------------------------------------------------------------------------------------------------------------- CLI

export type Io = { docker: DockerApi; manifestPath: string; now: () => Date; out: (s: string) => void; err: (s: string) => void };

const USAGE = `usage: images.ts <command> [options]
  preserve   [--sha <sha>] [--date YYYYMMDD] [--dry-run]       tag the RUNNING image (and the migrate image) with an immutable release tag
  record     --status deployed|failed|rolled_back --sha <sha> [--image-id <id>] [--previous-tag <tag>] [--deployed-at <iso>] [--note <text>]
  verify     --release <sha|tag|image-id> --confirmed-by <name> --yes-verified    mark verified (explicit human confirmation) and tag the image
  hold       --release <sel> --reason <text>   |   unhold --release <sel>
  retain     [--keep 3] [--execute]            keep the N most recent verified releases + current/running/previous/held; removes release TAGS only
  cleanup    --ids <id,id,...> [--execute]     delete explicitly listed untagged Performance build-stage images (never a prune)
  status                                       manifest, release tags and running images
Dry-run is the default for retain and cleanup; --execute is required to change anything.`;

const rollbackCommand = (tag: string): string =>
  `docker tag performance-web:${tag} performance-web:local && docker compose --env-file .env.production.local -f docker/docker-compose.yml up -d --force-recreate --no-deps web cron`;

export async function main(argv: string[], io: Io): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h") { io.out(USAGE); return cmd ? 0 : 2; }
  let v: Record<string, string | boolean | undefined>;
  try {
    v = parseArgs({
      args: rest,
      strict: true,
      options: {
        sha: { type: "string" }, date: { type: "string" }, status: { type: "string" }, "image-id": { type: "string" }, "previous-tag": { type: "string" },
        "deployed-at": { type: "string" }, note: { type: "string" }, release: { type: "string" }, "confirmed-by": { type: "string" }, "yes-verified": { type: "boolean" },
        reason: { type: "string" }, keep: { type: "string" }, ids: { type: "string" }, execute: { type: "boolean" }, "dry-run": { type: "boolean" },
      },
    }).values as Record<string, string | boolean | undefined>;
  } catch (e) { io.err(`${(e as Error).message}\n${USAGE}`); return 2; }
  const s = (k: string): string | undefined => (typeof v[k] === "string" ? (v[k] as string) : undefined);
  try {
    switch (cmd) {
      case "preserve": return cmdPreserve(io, s("sha"), s("date"), v["dry-run"] === true);
      case "record": return cmdRecord(io, s("status"), s("sha"), s("image-id"), s("previous-tag"), s("deployed-at"), s("note"));
      case "verify": return cmdVerify(io, s("release"), s("confirmed-by"), v["yes-verified"] === true);
      case "hold": return cmdHold(io, s("release"), s("reason") ?? "");
      case "unhold": return cmdHold(io, s("release"), null);
      case "retain": return cmdRetain(io, s("keep"), v.execute === true);
      case "cleanup": return cmdCleanup(io, s("ids"), v.execute === true);
      case "status": return cmdStatus(io);
      default: io.err(`unknown command: ${cmd}\n${USAGE}`); return 2;
    }
  } catch (e) { io.err(`ERROR: ${(e as Error).message}`); return 1; }
}

function cmdPreserve(io: Io, shaOpt: string | undefined, dateOpt: string | undefined, dry: boolean): number {
  const images = io.docker.images();
  const cur = currentServiceImages(io.docker.containers());
  if (cur.mismatch) io.err(`WARNING: performance-web-1 and performance-cron-1 run different images (${shortId(cur.web)} / ${shortId(cur.cron ?? "")}); preserving the web image`);
  const manifest = loadManifest(io.manifestPath);
  const webImage = images.find((i) => i.id === cur.web);
  const sha = shaOpt ?? revisionOf(webImage, manifest, cur.web);
  if (shaOpt !== undefined && !isSha(shaOpt)) throw new Error(`--sha is not a commit SHA: ${shaOpt}`);
  const known = manifest.releases.find((r) => r.imageId === cur.web);
  const date = dateOpt ?? dateStamp(known?.deployedAt ?? webImage?.created ?? io.now().toISOString());
  const migrateId = refMap(images).get(`${MIGRATE_REPO}:local`);
  const plan = planPreserve({ webImageId: cur.web, migrateImageId: migrateId, sha, date }, images);
  if (sha === null) io.err("WARNING: the running image has no revision label and is not in the manifest; tagging it release-unknown-... (pass --sha to name it)");
  for (const a of plan.actions) io.out(`${dry ? "WOULD " : ""}${a.action.toUpperCase().padEnd(8)} ${a.ref} -> ${shortId(a.imageId)}${a.existingImageId ? ` (already ${shortId(a.existingImageId)})` : ""}`);
  if (!plan.ok) { io.err("REFUSED: an immutable release tag already points at a different image; nothing was changed."); return 1; }
  if (dry) { io.out(`PRESERVE_TAG=${plan.webTag} (dry run: nothing changed)`); return 0; }
  applyPreserve(io.docker, plan);
  if (sha !== null && !known) {
    saveManifest(io.manifestPath, upsertRelease(manifest, {
      sha, imageId: cur.web, migrateImageId: migrateId, deployedAt: webImage?.created ?? io.now().toISOString(), status: "deployed", tag: plan.webTag, migrateTag: plan.migrateTag,
      rollbackCommand: rollbackCommand(plan.webTag), note: "recorded when preserved before a deploy; deployment time approximated by the image creation time",
    }));
  }
  io.out(`PRESERVE_TAG=${plan.webTag}`);
  io.out(`ROLLBACK: ${rollbackCommand(plan.webTag)}`);
  return 0;
}

function cmdRecord(io: Io, status: string | undefined, sha: string | undefined, imageIdOpt: string | undefined, previousTag: string | undefined, deployedAt: string | undefined, note: string | undefined): number {
  if (!status || !["deployed", "failed", "rolled_back"].includes(status)) throw new Error("--status must be deployed, failed or rolled_back (verified is set only by the verify command)");
  if (!sha || !isSha(sha)) throw new Error("--sha <commit sha> is required");
  const images = io.docker.images();
  const refs = refMap(images);
  const imageId = imageIdOpt ?? refs.get(`${WEB_REPO}:local`);
  if (!imageId) throw new Error(`no ${WEB_REPO}:local image and no --image-id`);
  const rec: ReleaseRecord = {
    sha: sha.toLowerCase(), imageId, migrateImageId: refs.get(`${MIGRATE_REPO}:local`), deployedAt: deployedAt ?? io.now().toISOString(), status: status as ReleaseStatus,
    previousTag, rollbackCommand: rollbackCommand(previousTag ?? "previous"), note,
  };
  saveManifest(io.manifestPath, upsertRelease(loadManifest(io.manifestPath), rec));
  io.out(`RECORDED ${status} ${sha.slice(0, 7)} image ${shortId(imageId)}${status === "deployed" ? `\nafter the authenticated verification passes, confirm with:\n  npx tsx scripts/release/images.ts verify --release ${sha.slice(0, 7)} --confirmed-by <your name> --yes-verified` : ""}`);
  return 0;
}

function cmdVerify(io: Io, release: string | undefined, by: string | undefined, confirmed: boolean): number {
  if (!release) throw new Error("--release <sha|tag|image-id> is required");
  const manifest = loadManifest(io.manifestPath);
  const { manifest: verified, record } = verifyRelease(manifest, release, { confirmed, by: by ?? "", now: io.now() });
  const images = io.docker.images();
  const plan = planPreserve({ webImageId: record.imageId, migrateImageId: record.migrateImageId, sha: record.sha, date: dateStamp(record.deployedAt) }, images);
  applyPreserve(io.docker, plan);
  const final = upsertRelease(verified, { ...record, tag: plan.webTag, migrateTag: plan.migrateTag });
  saveManifest(io.manifestPath, final);
  for (const a of plan.actions) io.out(`${a.action.toUpperCase().padEnd(8)} ${a.ref}`);
  io.out(`VERIFIED ${record.sha.slice(0, 7)} (image ${shortId(record.imageId)}) by ${record.verifiedBy} at ${record.verifiedAt}`);
  const r = planRetention({ manifest: final, images: io.docker.images(), containers: io.docker.containers() });
  io.out(`retention now: keep ${r.keep.length} release tag(s), ${r.remove.length} removable (nothing is removed until 'retain --execute')`);
  return 0;
}

function cmdHold(io: Io, release: string | undefined, reason: string | null): number {
  if (!release) throw new Error("--release is required");
  const m = loadManifest(io.manifestPath);
  const updated = setHold(m, release, reason);
  saveManifest(io.manifestPath, updated);
  io.out(`${reason === null ? "UNHELD" : "HELD"} ${findRelease(updated, release).sha.slice(0, 7)}${reason ? `: ${reason}` : ""}`);
  return 0;
}

function cmdRetain(io: Io, keepOpt: string | undefined, execute: boolean): number {
  const keep = keepOpt === undefined ? undefined : Number(keepOpt);
  if (keep !== undefined && (!Number.isInteger(keep) || keep < 1)) throw new Error("--keep must be a whole number >= 1");
  const plan = planRetention({ manifest: loadManifest(io.manifestPath), images: io.docker.images(), containers: io.docker.containers(), keepVerified: keep });
  for (const k of plan.keep) io.out(`KEEP    ${k.ref} (${shortId(k.imageId)}): ${k.reasons.join("; ")}`);
  for (const b of plan.blocked) io.out(`BLOCKED ${b.ref} (${shortId(b.imageId)}): ${b.reason}`);
  for (const r of plan.remove) io.out(`${execute ? "REMOVE " : "WOULD REMOVE "}${r.ref} (${shortId(r.imageId)}): ${r.reason}${r.deletesImage ? " [last tag: the image itself would be deleted]" : ""}`);
  if (!execute) { io.out(`dry run: ${plan.remove.length} tag(s) removable. Re-run with --execute to apply (tags only; never a prune).`); return 0; }
  const res = applyRetention(io.docker, plan);
  for (const sk of res.skipped) io.out(`SKIPPED ${sk.ref}: ${sk.reason}`);
  io.out(`removed ${res.removed.length} release tag(s)`);
  return 0;
}

function provenanceFor(docker: DockerApi): (imageId: string) => { ok: boolean; why: string } {
  const images = docker.images();
  const sets = (pred: (t: string) => boolean): string[][] => images.filter((i) => i.tags.some(pred)).map((i) => docker.layers(i.id));
  const performanceLayerSets = sets((t) => t.startsWith(`${WEB_REPO}:`) || t.startsWith(`${MIGRATE_REPO}:`));
  const momusLayerSets = sets((t) => t.startsWith("momus-"));
  return (id) => provesPerformanceOrigin({ layers: docker.layers(id), performanceLayerSets, momusLayerSets, history: docker.historyText(id) });
}

function cmdCleanup(io: Io, idsOpt: string | undefined, execute: boolean): number {
  const ids = (idsOpt ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (ids.length === 0) { io.out("REFUSE (none): cleanup takes explicit ids only (--ids <id>[,<id>...]); there is no pattern or 'all' mode."); return 2; }
  const manifest = loadManifest(io.manifestPath);
  const provenance = provenanceFor(io.docker);
  const plan = planCleanup({ ids, images: io.docker.images(), containers: io.docker.containers(), manifest, provenance });
  for (const d of plan) io.out(`${d.action === "delete" ? (execute ? "DELETE " : "WOULD DELETE ") : "REFUSE "} ${d.id === "(none)" ? d.id : shortId(d.id)}: ${d.reason}`);
  const refused = plan.filter((d) => d.action === "refuse").length;
  if (!execute) { io.out(`dry run: ${plan.length - refused} deletable, ${refused} refused. Re-run with --execute to delete exactly the deletable ids (by id, never a prune).`); return refused > 0 ? 2 : 0; }
  const res = applyCleanup(io.docker, { ids, manifest, provenance });
  for (const r of res.refused) io.out(`REFUSED at execution time ${shortId(r.id)}: ${r.reason}`);
  io.out(`deleted ${res.deleted.length} image(s): ${res.deleted.map(shortId).join(", ") || "none"}`);
  return res.refused.length > 0 ? 2 : 0;
}

function cmdStatus(io: Io): number {
  const m = loadManifest(io.manifestPath);
  const images = io.docker.images();
  const containers = io.docker.containers();
  io.out(`manifest: ${io.manifestPath} (${m.releases.length} release record(s))`);
  for (const r of m.releases) io.out(`  ${r.sha.slice(0, 7)} ${r.status.padEnd(11)} image ${shortId(r.imageId)} deployed ${r.deployedAt}${r.verifiedBy ? ` verified by ${r.verifiedBy}` : ""}${r.hold ? ` HOLD: ${r.hold}` : ""}${r.tag ? ` tag ${r.tag}` : ""}`);
  io.out("release tags in Docker:");
  for (const [ref, id] of refMap(images)) if (ref.split(":")[1]?.startsWith("release-") && (ref.startsWith(`${WEB_REPO}:`) || ref.startsWith(`${MIGRATE_REPO}:`))) io.out(`  ${ref} -> ${shortId(id)}`);
  const running = containers.filter((c) => c.state === "running" && c.name.startsWith("performance-"));
  io.out(`running: ${running.map((c) => `${c.name}=${shortId(c.imageId)}`).join(" ")}`);
  const refs = refMap(images);
  io.out(`pointers: previous=${shortId(refs.get("performance-web:previous") ?? "-")} local=${shortId(refs.get("performance-web:local") ?? "-")}`);
  return 0;
}
