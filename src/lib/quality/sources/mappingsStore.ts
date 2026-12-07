import { prisma } from "@/lib/db";
import { conflictFor, loadOrgTypes, norm, validateMappingValue, type MappingKind } from "../mappings";

// Mapping writes. Each write and its audit row commit in ONE transaction. Deleting a mapping never deletes evidence rows: it only changes what a
// FUTURE materialisation and the reads recognise (the Sources page tells the admin to re-run materialisation).

export class MappingError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const audit = (tx: Pick<typeof prisma, "auditLog">, userId: number, action: string, id: number, kind: string, before: unknown, after: unknown) =>
  tx.auditLog.create({ data: { userId, action, category: "quality", resourceType: "quality_source_mapping", resourceId: String(id), details: JSON.stringify({ kind }), beforeState: before === null ? null : JSON.stringify(before), afterState: after === null ? null : JSON.stringify(after) } });

export async function createMapping(userId: number, kind: unknown, value: unknown): Promise<{ id: number; kind: MappingKind; value: string }> {
  const v = validateMappingValue(kind, value);
  if (!v.ok) throw new MappingError(422, v.message);
  // The organisation settings define what an issue type IS. Refuse a mapping that contradicts them, with the reason, instead of storing a copy
  // that the metrics would then have to ignore.
  const org = await loadOrgTypes();
  const conflict = conflictFor(v.kind, v.value, org);
  if (conflict) throw new MappingError(409, conflict.message);
  if (v.kind === "defect_type" && org.defect.length > 0) throw new MappingError(409, `"${v.value}" is already a defect type through the organisation settings; nothing needs to be saved here.`);
  return prisma.$transaction(async (tx) => {
    const same = (await tx.qualitySourceMapping.findMany({ where: { kind: v.kind }, select: { value: true } })).some((r) => norm(r.value) === norm(v.value));
    if (same) throw new MappingError(409, "That name is already mapped for this kind.");
    const row = await tx.qualitySourceMapping.create({ data: { kind: v.kind, value: v.value, createdByUserId: userId } });
    await audit(tx, userId, "quality.mapping.created", row.id, v.kind, null, { kind: v.kind, value: v.value });
    return { id: row.id, kind: v.kind, value: row.value };
  });
}

export async function deleteMapping(userId: number, kind: unknown, value: unknown): Promise<{ id: number }> {
  const v = validateMappingValue(kind, value);
  if (!v.ok) throw new MappingError(422, v.message);
  return prisma.$transaction(async (tx) => {
    const row = (await tx.qualitySourceMapping.findMany({ where: { kind: v.kind } })).find((r) => norm(r.value) === norm(v.value));
    if (!row) throw new MappingError(404, "That name is not mapped for this kind.");
    await tx.qualitySourceMapping.delete({ where: { id: row.id } });
    await audit(tx, userId, "quality.mapping.deleted", row.id, v.kind, { kind: row.kind, value: row.value }, null);
    return { id: row.id };
  });
}
