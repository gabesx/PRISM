import { prisma } from "@/lib/db";

export const LEGAL_TYPES = ["terms", "privacy"] as const;
export type LegalType = (typeof LEGAL_TYPES)[number];

export type EffectiveVersion = { versionId: number; version: number; title: string; effectiveAt: Date };

/**
 * The version of a policy in force at `now`: published (not withdrawn) with the latest effective date that has
 * arrived. A version published for a future date is not in force yet — it neither blocks anyone nor appears on the
 * login page until its time comes. Enforcement (phase 6) and the public config both read this one function.
 */
export async function getEffectiveVersion(type: LegalType, now: Date = new Date()): Promise<EffectiveVersion | null> {
  const row = await prisma.legalDocumentVersion.findFirst({
    where: { document: { type }, status: "published", effectiveAt: { lte: now } },
    orderBy: { effectiveAt: "desc" },
    select: { id: true, version: true, title: true, effectiveAt: true },
  });
  if (!row || !row.effectiveAt) return null;
  return { versionId: row.id, version: row.version, title: row.title, effectiveAt: row.effectiveAt };
}
