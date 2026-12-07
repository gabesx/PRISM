// People · Bug & Defects — pure breakdowns over a person's reported items.
//
// Three cuts of the same reported bug/defect set: AC vs non-AC (by Jira label),
// per service/feature, and per epic/parent. All null-safe; unknowns bucket to
// "Unassigned" / "No epic" / "Unlabelled".

export type BugDefectItem = {
  kind: "bug" | "defect";
  severity?: string | null;
  service?: string | null;
  parentKey?: string | null;
  parentSummary?: string | null;
  labels?: string[];
};

export type AcStatus = "ac" | "non_ac" | "unlabelled";

const lower = (xs: string[]) => xs.map((x) => x.trim().toLowerCase()).filter(Boolean);
const hits = (labels: string[], set: Set<string>) =>
  labels.some((l) => set.has(l.trim().toLowerCase()));

/**
 * Classify one item's AC status from its labels. AC wins over non-AC when both
 * label sets match; neither ⇒ "unlabelled".
 */
export function classifyAc(
  labels: string[] | undefined,
  acLabels: string[],
  nonAcLabels: string[]
): AcStatus {
  const ls = labels ?? [];
  if (hits(ls, new Set(lower(acLabels)))) return "ac";
  if (hits(ls, new Set(lower(nonAcLabels)))) return "non_ac";
  return "unlabelled";
}

export type AcBucket = { bugs: number; defects: number; total: number };
export type AcSplit = Record<AcStatus, AcBucket>;

function emptyBucket(): AcBucket {
  return { bugs: 0, defects: 0, total: 0 };
}

function tallyKind(bucket: AcBucket, kind: "bug" | "defect") {
  if (kind === "bug") bucket.bugs++;
  else bucket.defects++;
  bucket.total++;
}

export function splitByAc(
  items: BugDefectItem[],
  acLabels: string[],
  nonAcLabels: string[]
): AcSplit {
  const split: AcSplit = { ac: emptyBucket(), non_ac: emptyBucket(), unlabelled: emptyBucket() };
  for (const it of items) {
    tallyKind(split[classifyAc(it.labels, acLabels, nonAcLabels)], it.kind);
  }
  return split;
}

export type GroupRow = { key: string; label: string; bugs: number; defects: number; total: number; fallback: boolean };

function groupBy(
  items: BugDefectItem[],
  keyOf: (it: BugDefectItem) => { key: string; label: string },
  fallbackKey: string
): GroupRow[] {
  const rows = new Map<string, GroupRow>();
  for (const it of items) {
    const { key, label } = keyOf(it);
    let row = rows.get(key);
    if (!row) {
      row = { key, label, bugs: 0, defects: 0, total: 0, fallback: key === fallbackKey };
      rows.set(key, row);
    }
    tallyKind(row, it.kind);
  }
  // Most items first; the fallback bucket ("Unassigned"/"No epic") sorts last.
  return [...rows.values()].sort((a, b) => {
    if (a.key === fallbackKey) return 1;
    if (b.key === fallbackKey) return -1;
    return b.total - a.total || a.label.localeCompare(b.label);
  });
}

const UNASSIGNED = "__unassigned__";
const NO_EPIC = "__no_epic__";

/** Per service/feature. Null/blank service → "Unassigned" (sorts last). */
export function groupByService(items: BugDefectItem[]): GroupRow[] {
  return groupBy(
    items,
    (it) => {
      const s = it.service?.trim();
      return s ? { key: s, label: s } : { key: UNASSIGNED, label: "Unassigned" };
    },
    UNASSIGNED
  );
}

/** Per epic/parent. Null parent → "No epic" (sorts last). Label prefers the
 *  parent summary, falling back to the key. */
export function groupByParent(items: BugDefectItem[]): GroupRow[] {
  return groupBy(
    items,
    (it) => {
      const key = it.parentKey?.trim();
      if (!key) return { key: NO_EPIC, label: "No epic" };
      const label = it.parentSummary?.trim() ? `${it.parentSummary!.trim()} (${key})` : key;
      return { key, label };
    },
    NO_EPIC
  );
}
