import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { MAX_DESCRIPTION_CHARS } from "./adf";
import { bumpCacheVersion } from "@/lib/settings";

// Administrator edit of a tracker row, written DIRECTLY to jira_issues (the table the tracker reads).
//
// What this is, and what it is not:
//  * It edits only the tracker's display fields (below); never ids, timestamps, sync flags (jira_*), archive (deleted_at) or history.
//  * It is NOT durable against Jira: the sync rewrites an issue's row from its history snapshot whenever that issue changes in Jira, and
//    a full rebuild rewrites every row. The UI says so. jira_table_history is never touched, so history-mode dashboards do not see edits.
//  * Every edit is audited (who, when, the fields changed with before/after) in the same transaction as the update.
//  * Optimistic concurrency: the editor sends the row's version (its updated_at); if the row changed since (a sync, another admin) the
//    edit is refused with 409 instead of silently overwriting that change.

export const ACTION_EDIT = "performance.tracker_row.edit";

import type { EditChanges, EditOptions, EditSnapshot, EditableField } from "./rowEditTypes";
import { EDITABLE_FIELDS } from "./rowEditTypes";
export type { EditChanges, EditOptions, EditSnapshot, EditValues, EditableField, Option } from "./rowEditTypes";
export { EDITABLE_FIELDS } from "./rowEditTypes";

export type EditFailure = { ok: false; status: 404 | 409 | 422; code: "not_found" | "state_changed" | "invalid"; message: string; fields?: Record<string, string> };
export type EditSuccess = { ok: true; changed: EditableField[]; version: string };

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const MAX_SHORT = 500;
const MAX_LABELS = 50;
const MAX_LABEL = 100;

const splitLabels = (s: string | null): string[] => (s ? s.split(",").map((l) => l.trim()).filter(Boolean) : []);
const isoDate = (d: Date | null) => (d ? d.toISOString() : null);

type Scope = { allowedTypes: string[] };

async function findEditable(key: string, scope: Scope) {
  const row = await prisma.jiraIssue.findUnique({ where: { issueKey: key }, include: { issueType: { select: { name: true } } } });
  if (!row || row.deletedAt || !row.issueType || !scope.allowedTypes.includes(row.issueType.name)) return null;
  return row;
}

export async function loadEditSnapshot(key: string, scope: Scope): Promise<EditSnapshot | null> {
  const r = await findEditable(key, scope);
  if (!r) return null;
  return {
    key,
    version: r.updatedAt.toISOString(),
    state: r.jiraDeletedAt ? "deleted" : r.jiraMissingSince ? "candidate" : "active",
    values: {
      summary: r.summary ?? "", statusId: r.statusId, issueTypeId: r.issueTypeId, assigneeId: r.assigneeId, reporterId: r.reporterId, ownerId: r.ownerId,
      parentKey: r.parentKey, parentSummary: r.parentSummary, severityId: r.severityId, serviceId: r.serviceId, labels: splitLabels(r.labels),
      description: r.description, createdDate: isoDate(r.createdDate), endDate: isoDate(r.resolutionDate),
    },
  };
}

export async function loadEditOptions(scope: Scope): Promise<EditOptions> {
  const [statuses, issueTypes, severities, services, people] = await Promise.all([
    prisma.jiraStatus.findMany({ where: { deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.jiraIssueType.findMany({ where: { name: { in: scope.allowedTypes }, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.jiraSeverity.findMany({ where: { deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.jiraService.findMany({ where: { deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.jiraUser.findMany({ where: { deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return { statuses, issueTypes, severities, services, people };
}

// ---------------------------------------------------------------------------------------------------------------- validation

const isId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const parseDate = (v: unknown): Date | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(v.trim())) return null;
  const d = new Date(v.trim().length === 10 ? `${v.trim()}T00:00:00Z` : v.trim());
  return Number.isNaN(d.getTime()) || d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2100 ? null : d;
};

/** Validates a change set. Unknown fields are rejected (an allow-list, so a column can never be edited by naming it). */
export async function validateChanges(raw: unknown, scope: Scope): Promise<{ ok: true; changes: EditChanges } | { ok: false; fields: Record<string, string> }> {
  const fields: Record<string, string> = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, fields: { changes: "changes must be an object" } };
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(input)) if (!(EDITABLE_FIELDS as readonly string[]).includes(k)) fields[k] = "not an editable field";
  const has = (k: EditableField) => Object.prototype.hasOwnProperty.call(input, k);
  const nul = (v: unknown) => v === null;

  const clean = (v: string) => v.replace(/\u0000/g, "");

  if (has("summary")) {
    const v = input.summary;
    if (typeof v === "string" && v.length <= MAX_SHORT) out.summary = clean(v).trim();
    else fields.summary = `text up to ${MAX_SHORT} characters`;
  }
  if (has("parentSummary")) {
    const v = input.parentSummary;
    if (nul(v)) out.parentSummary = null;
    else if (typeof v === "string" && v.length <= MAX_SHORT) out.parentSummary = clean(v).trim() || null;
    else fields.parentSummary = `text up to ${MAX_SHORT} characters`;
  }
  if (has("parentKey")) {
    const v = input.parentKey;
    if (nul(v) || v === "") out.parentKey = null;
    else if (typeof v === "string" && ISSUE_KEY.test(v.trim())) out.parentKey = v.trim().toUpperCase();
    else fields.parentKey = "an issue key such as ABC-123, or empty";
  }
  if (has("labels")) {
    const l = input.labels;
    if (!Array.isArray(l) || l.length > MAX_LABELS || l.some((x) => typeof x !== "string" || x.trim() === "" || x.length > MAX_LABEL || x.includes(","))) {
      fields.labels = `a list of up to ${MAX_LABELS} labels, each non-empty, up to ${MAX_LABEL} characters, without commas`;
    } else {
      out.labels = [...new Set((l as string[]).map((x) => x.trim()))];
    }
  }
  if (has("description")) {
    const v = input.description;
    if (typeof v === "string" && v.length <= MAX_DESCRIPTION_CHARS) out.description = clean(v).replace(/\r\n?/g, "\n");
    else fields.description = `text up to ${MAX_DESCRIPTION_CHARS} characters ("" means no description)`;
  }
  if (has("createdDate")) {
    const d = parseDate(input.createdDate);
    if (d) out.createdDate = d.toISOString();
    else fields.createdDate = "a valid date (YYYY-MM-DD or ISO), required";
  }
  if (has("endDate")) {
    if (nul(input.endDate) || input.endDate === "") out.endDate = null;
    else {
      const d = parseDate(input.endDate);
      if (d) out.endDate = d.toISOString();
      else fields.endDate = "a valid date (YYYY-MM-DD or ISO), or empty";
    }
  }

  // Dimension choices are ids of EXISTING rows (never free text), so no value can be invented.
  const dims: [EditableField, "status" | "type" | "severity" | "service" | "person", boolean][] = [
    ["statusId", "status", false], ["issueTypeId", "type", false], ["severityId", "severity", true], ["serviceId", "service", true],
    ["assigneeId", "person", true], ["ownerId", "person", true], ["reporterId", "person", true],
  ];
  for (const [field, kind, nullable] of dims) {
    if (!has(field)) continue;
    const v = input[field];
    if (nul(v)) {
      if (nullable) out[field] = null;
      else fields[field] = "required";
      continue;
    }
    if (!isId(v)) {
      fields[field] = "must be the id of an existing choice";
      continue;
    }
    let exists: { id: number } | null;
    if (kind === "status") exists = await prisma.jiraStatus.findFirst({ where: { id: v, deletedAt: null }, select: { id: true } });
    else if (kind === "type") exists = await prisma.jiraIssueType.findFirst({ where: { id: v, name: { in: scope.allowedTypes }, deletedAt: null }, select: { id: true } });
    else if (kind === "severity") exists = await prisma.jiraSeverity.findFirst({ where: { id: v, deletedAt: null }, select: { id: true } });
    else if (kind === "service") exists = await prisma.jiraService.findFirst({ where: { id: v, deletedAt: null }, select: { id: true } });
    else exists = await prisma.jiraUser.findFirst({ where: { id: v, deletedAt: null }, select: { id: true } });
    if (exists) out[field] = v;
    else fields[field] = kind === "type" ? "must be one of the tracker's bug/defect types" : "no such choice";
  }
  return Object.keys(fields).length > 0 ? { ok: false, fields } : { ok: true, changes: out as EditChanges };
}

// ---------------------------------------------------------------------------------------------------------------- edit

const clip = (v: unknown): unknown => (typeof v === "string" && v.length > 1000 ? `${v.slice(0, 1000)}… (+${v.length - 1000} chars)` : v);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export async function editIssue(key: string, actor: { id: number }, changesRaw: unknown, version: string, scope: Scope): Promise<EditSuccess | EditFailure> {
  if (!ISSUE_KEY.test(key)) return { ok: false, status: 404, code: "not_found", message: "Issue not found." };
  const validated = await validateChanges(changesRaw, scope);
  if (!validated.ok) return { ok: false, status: 422, code: "invalid", message: "Some fields are not valid.", fields: validated.fields };
  const versionDate = new Date(version);
  if (Number.isNaN(versionDate.getTime())) return { ok: false, status: 422, code: "invalid", message: "Missing or invalid version.", fields: { version: "required" } };

  const current = await loadEditSnapshot(key, scope);
  if (!current) return { ok: false, status: 404, code: "not_found", message: "Issue not found." };

  // Only fields whose value actually differs are written and audited.
  const cur = current.values;
  const c = validated.changes;
  const changed: EditableField[] = [];
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const f of EDITABLE_FIELDS) {
    if (!(f in c)) continue;
    const next = (c as Record<string, unknown>)[f];
    const prev = (cur as Record<string, unknown>)[f];
    if (f === "description" ? prev === next : same(prev, next)) continue;
    changed.push(f);
    before[f] = clip(prev);
    after[f] = clip(next);
  }
  if (changed.length === 0) return { ok: true, changed, version: current.version };

  const data: Prisma.JiraIssueUncheckedUpdateManyInput = {};
  if ("summary" in c) data.summary = c.summary ?? "";
  if ("statusId" in c) data.statusId = c.statusId;
  if ("issueTypeId" in c) data.issueTypeId = c.issueTypeId;
  if ("assigneeId" in c) data.assigneeId = c.assigneeId;
  if ("reporterId" in c) data.reporterId = c.reporterId;
  if ("ownerId" in c) data.ownerId = c.ownerId;
  if ("parentKey" in c) data.parentKey = c.parentKey;
  if ("parentSummary" in c) data.parentSummary = c.parentSummary;
  if ("severityId" in c) data.severityId = c.severityId;
  if ("serviceId" in c) data.serviceId = c.serviceId;
  if ("labels" in c) data.labels = c.labels && c.labels.length > 0 ? c.labels.join(",") : null;
  if ("description" in c) data.description = c.description;
  if ("createdDate" in c) data.createdDate = c.createdDate ? new Date(c.createdDate) : undefined;
  if ("endDate" in c) data.resolutionDate = c.endDate ? new Date(c.endDate) : null;

  const result = await prisma.$transaction(async (tx) => {
    // Conditional on the version the editor saw: a sync or another administrator in between makes this a 409, never a silent overwrite.
    const updated = await tx.jiraIssue.updateMany({ where: { issueKey: key, deletedAt: null, updatedAt: versionDate }, data });
    if (updated.count === 0) return null;
    await tx.auditLog.create({
      data: {
        userId: actor.id, action: ACTION_EDIT, category: "general", resourceType: "jira_issue", resourceId: key,
        details: JSON.stringify({ issueKey: key, changedFields: changed, note: "Edited directly in the database; Jira may overwrite it the next time the issue changes." }),
        beforeState: JSON.stringify(before), afterState: JSON.stringify(after),
      },
    });
    return (await tx.jiraIssue.findUnique({ where: { issueKey: key }, select: { updatedAt: true } }))!.updatedAt;
  });
  if (!result) return { ok: false, status: 409, code: "state_changed", message: "This issue changed since you opened it (a sync or another administrator). Reload it and apply your edit again." };

  await bumpCacheVersion().catch(() => undefined); // star-schema readers (database mode) pick the edit up
  return { ok: true, changed, version: result.toISOString() };
}
