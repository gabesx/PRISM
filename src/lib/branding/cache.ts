/**
 * Short-lived cache of which branding assets exist (kind and content hash only, never bytes), for the places that ask
 * on every page render: the header logo and the favicon. Saving branding clears it on this instance; other instances
 * converge within the TTL, like the settings snapshot.
 */
import { prisma } from "@/lib/db";

const TTL_MS = 15_000;
type Meta = Map<string, string>; // kind -> sha256
const shared = globalThis as unknown as { brandAssetMeta?: { at: number; data: Meta } | null };

export async function getBrandAssetHashes(): Promise<Meta> {
  const hit = shared.brandAssetMeta;
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
  const rows = await prisma.brandAsset.findMany({ select: { kind: true, sha256: true } });
  const data: Meta = new Map(rows.map((r) => [r.kind, r.sha256]));
  shared.brandAssetMeta = { at: Date.now(), data };
  return data;
}

export function invalidateBrandAssetCache(): void {
  shared.brandAssetMeta = null;
}

export const brandAssetUrl = (kind: string, sha256: string) => `/api/public/brand/${kind}?v=${sha256.slice(0, 12)}`;
