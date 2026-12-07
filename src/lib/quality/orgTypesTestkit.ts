// Test support for the real-database quality suites. Their fixtures use synthetic issue-type names ("OVW Bug", "CVG Execution", ...). Under the
// organisation-settings-first rule such a name is a defect/test type only if the ORGANISATION settings list it, exactly as a real admin would
// configure it. These helpers do that for a suite and remove it again, so suites cannot leak settings into each other. Localhost databases only.
import { SETTING_DEFAULTS } from "@/lib/settings";

export const ORG_TYPE_KEYS = [
  "performance.defect_issue_type_names",
  "performance.bug_issue_type_names",
  "performance.digest.project.test_issue_types",
  "performance.digest.project.container_issue_types",
] as const;

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** The organisation defaults plus the names this suite's fixtures use. */
export async function setOrgTypesForTest(extra: { defect?: string[]; test?: string[]; container?: string[] }): Promise<void> {
  const { setSetting } = await import("@/lib/settings");
  const d = SETTING_DEFAULTS;
  await setSetting("performance.defect_issue_type_names", [...asList(d["performance.defect_issue_type_names"]), ...(extra.defect ?? [])]);
  await setSetting("performance.bug_issue_type_names", asList(d["performance.bug_issue_type_names"]));
  await setSetting("performance.digest.project.test_issue_types", [...asList(d["performance.digest.project.test_issue_types"]), ...(extra.test ?? [])]);
  await setSetting("performance.digest.project.container_issue_types", [...asList(d["performance.digest.project.container_issue_types"]), ...(extra.container ?? [])]);
}

export async function clearOrgTypesForTest(): Promise<void> {
  const { prisma } = await import("@/lib/db");
  const { invalidateSettingsSnapshot } = await import("@/lib/settings");
  await prisma.setting.deleteMany({ where: { key: { in: [...ORG_TYPE_KEYS] } } });
  invalidateSettingsSnapshot();
}

/** An organisation that has configured no defect or bug types at all: the only state in which "no defect type is mapped" still exists. */
export async function setNoOrgDefectTypesForTest(): Promise<void> {
  const { setSetting } = await import("@/lib/settings");
  await setSetting("performance.defect_issue_type_names", []);
  await setSetting("performance.bug_issue_type_names", []);
}
