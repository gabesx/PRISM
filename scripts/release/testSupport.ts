// Test-only support: an in-memory Docker that copies the dangerous real behaviours (tag moves silently, removal fails while a container uses the image).
import type { ContainerRow, DockerApi, ImageRow } from "./imageRetention";

/** A full-length image id made of one hex character, e.g. id("a") = sha256:aaaa...a */
export const id = (c: string): string => `sha256:${c.repeat(64)}`;
export type FakeImage = { created: string; size: number; labels: Record<string, string>; layers: string[]; history: string; tags: Set<string> };

/**
 * In-memory Docker that copies the DANGEROUS real behaviours on purpose:
 *  - `docker tag` silently MOVES an existing tag to the new image (so only the code's own guard can prevent an overwrite);
 *  - removing the last tag / an image fails while any container (running or stopped) uses it;
 *  - `rmi <id>` of a tagged image fails (we never force).
 */
export class FakeDocker implements DockerApi {
  imgs = new Map<string, FakeImage>();
  ctrs: ContainerRow[] = [];
  calls: string[] = [];
  addImage(imageId: string, tags: string[] = [], o: Partial<FakeImage> = {}): this {
    this.imgs.set(imageId, { created: "2026-11-13T10:00:00+07:00", size: 111, labels: {}, layers: [imageId.slice(7, 13)], history: "", tags: new Set(tags), ...o });
    return this;
  }
  addContainer(name: string, imageId: string, state = "running"): this {
    this.ctrs.push({ id: name.slice(0, 12), name, imageId, state });
    return this;
  }
  tagsOf(imageId: string): string[] { return [...(this.imgs.get(imageId)?.tags ?? [])].sort(); }
  images(): ImageRow[] { return [...this.imgs].map(([i, v]) => ({ id: i, tags: [...v.tags].sort(), created: v.created, sizeBytes: v.size, labels: { ...v.labels } })); }
  containers(): ContainerRow[] { return this.ctrs.map((c) => ({ ...c })); }
  layers(i: string): string[] { return this.imgs.get(i)?.layers ?? []; }
  historyText(i: string): string { return this.imgs.get(i)?.history ?? ""; }
  tag(imageId: string, ref: string): void {
    this.calls.push(`tag ${imageId.slice(7, 13)} ${ref}`);
    if (!this.imgs.has(imageId)) throw new Error(`No such image: ${imageId}`);
    for (const v of this.imgs.values()) v.tags.delete(ref); // real docker moves the tag
    this.imgs.get(imageId)?.tags.add(ref);
  }
  removeTag(ref: string): void {
    this.calls.push(`rmi ${ref}`);
    const holder = [...this.imgs].find(([, v]) => v.tags.has(ref));
    if (!holder) throw new Error(`No such image: ${ref}`);
    const [i, v] = holder;
    if (v.tags.size === 1 && this.ctrs.some((c) => c.imageId === i)) throw new Error(`conflict: unable to remove repository reference ${ref} (container is using its referenced image)`);
    v.tags.delete(ref);
    if (v.tags.size === 0) this.imgs.delete(i);
  }
  removeImageById(imageId: string): void {
    this.calls.push(`rmi ${imageId.slice(7, 13)}`);
    const v = this.imgs.get(imageId);
    if (!v) throw new Error(`No such image: ${imageId}`);
    if (v.tags.size > 0) throw new Error("image is referenced in multiple repositories (not forced)");
    if (this.ctrs.some((c) => c.imageId === imageId)) throw new Error("image is being used by a stopped container");
    this.imgs.delete(imageId);
  }
}
