import { json, qualityGate, readBody } from "@/lib/quality/gate";
import { createMapping, deleteMapping, MappingError } from "@/lib/quality/sources/mappingsStore";

export const dynamic = "force-dynamic";

// Mapping writes: qualityGate("metrics", "quality.configure"); the write and its audit row share one transaction. Deleting a mapping never deletes
// evidence rows: it only changes what future materialisation and reads recognise (re-run materialisation to apply it).

const fail = (e: unknown, what: string) => {
  if (e instanceof MappingError) return json({ message: e.message }, e.status);
  console.error(`[quality-sources] ${what} failed:`, e instanceof Error ? e.message : "unknown error");
  return json({ message: `Could not ${what}.` }, 500);
};

/** body: { kind, value } */
export async function POST(req: Request) {
  const g = await qualityGate("metrics", "quality.configure");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b) return json({ message: "Invalid request." }, 400);
  if (Object.keys(b).some((k) => k !== "kind" && k !== "value")) return json({ message: "Unknown field in the request." }, 422);
  try {
    return json({ mapping: await createMapping(g.user.id, b.kind, b.value) }, 201);
  } catch (e) {
    return fail(e, "save the mapping");
  }
}

/** body: { kind, value } */
export async function DELETE(req: Request) {
  const g = await qualityGate("metrics", "quality.configure");
  if (!g.ok) return g.response;
  const b = await readBody(req);
  if (!b) return json({ message: "Invalid request." }, 400);
  if (Object.keys(b).some((k) => k !== "kind" && k !== "value")) return json({ message: "Unknown field in the request." }, 422);
  try {
    await deleteMapping(g.user.id, b.kind, b.value);
    return json({ note: "Evidence already materialised is kept. Re-run materialisation to apply the change." });
  } catch (e) {
    return fail(e, "delete the mapping");
  }
}
