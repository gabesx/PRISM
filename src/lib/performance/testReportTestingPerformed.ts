export const TEST_STATUSES = ["Not Started", "In Progress", "Completed", "Blocked"] as const;
export type TestStatus = (typeof TEST_STATUSES)[number];

export type TestTypeRow = { name: string; description: string; environment: string; status: TestStatus };
export type EffortRow = { activity: string; planned: number; actual: number };

export const ROW_CAP = 20;
export const NAME_MAX_LENGTH = 120;
export const DESCRIPTION_MAX_LENGTH = 300;
export const NOTE_MAX_LENGTH = 1000;
const EFFORT_MAX = 9999.9;

export const DEFAULT_TEST_TYPES: TestTypeRow[] = [
  "Functional Testing",
  "Integration Testing",
  "Regression Testing",
  "Defect Retesting",
  "Release Sanity Testing",
].map((name) => ({ name, description: "", environment: "", status: "Not Started" }));

export const DEFAULT_EFFORT: EffortRow[] = [
  "Functional and feature testing",
  "Regression and sanity cycles",
  "Defect retesting",
  "Test coordination and reporting",
].map((activity) => ({ activity, planned: 0, actual: 0 }));

const round1 = (n: number) => Math.round(n * 10) / 10;

export function effortTotals(rows: EffortRow[]): { planned: number; actual: number } {
  return {
    planned: round1(rows.reduce((sum, row) => sum + row.planned, 0)),
    actual: round1(rows.reduce((sum, row) => sum + row.actual, 0)),
  };
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

function text(value: unknown, max: number, required: boolean): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length > max || (required && !trimmed)) return null;
  return trimmed;
}

function days(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > EFFORT_MAX) return null;
  return Math.abs(value * 10 - Math.round(value * 10)) < 1e-9 ? round1(value) : null;
}

export function normalizeTestTypes(value: unknown): TestTypeRow[] | null {
  if (!Array.isArray(value) || value.length > ROW_CAP) return null;
  const rows: TestTypeRow[] = [];
  for (const entry of value) {
    const row = record(entry);
    if (!row) return null;
    const name = text(row.name, NAME_MAX_LENGTH, true);
    const description = text(row.description, DESCRIPTION_MAX_LENGTH, false);
    const environment = text(row.environment, NAME_MAX_LENGTH, false);
    const status = TEST_STATUSES.find((s) => s === row.status);
    if (name === null || description === null || environment === null || !status) return null;
    rows.push({ name, description, environment, status });
  }
  return rows;
}

export function normalizeEffort(value: unknown): EffortRow[] | null {
  if (!Array.isArray(value) || value.length > ROW_CAP) return null;
  const rows: EffortRow[] = [];
  for (const entry of value) {
    const row = record(entry);
    if (!row) return null;
    const activity = text(row.activity, NAME_MAX_LENGTH, true);
    const planned = days(row.planned);
    const actual = days(row.actual);
    if (activity === null || planned === null || actual === null) return null;
    rows.push({ activity, planned, actual });
  }
  return rows;
}
