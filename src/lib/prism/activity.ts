import type { SecurityAction } from "@/lib/audit/security";
import { prisma } from "@/lib/db";

// The activity log in Settings: who changed what in PRISM. Everyone who can open Settings can read it, so it is built from an explicit list:
//   * only the actions below are ever read. Linking and unlinking a personal GitHub account is left out, being that person's own business;
//   * stored values are never passed on as they are. Each entry is a sentence made here, from names and numbers; a changed setting is named, its value is not
//     shown, and the text of a comment is not in the audit trail at all.

export const ACTIVITY_AREAS = ["settings", "repositories", "executors", "comments"] as const;
export type ActivityArea = (typeof ACTIVITY_AREAS)[number];
export const isActivityArea = (v: unknown): v is ActivityArea => ACTIVITY_AREAS.some((a) => a === v);

export const AREA_ACTIONS: Record<ActivityArea, readonly SecurityAction[]> = {
  settings: ["prism.config_changed", "prism.installation_changed"],
  repositories: ["prism.repository_onboarded", "prism.repository_disabled", "prism.repository_removed", "prism.data_purged"],
  executors: ["prism.executor_set", "prism.executor_cleared", "prism.executor_person_created", "prism.executor_person_updated", "prism.executor_person_deleted"],
  comments: ["prism.note_created", "prism.note_edited", "prism.note_deleted", "prism.note_resolved", "prism.note_reopened"],
};

/** `actor` is null when PRISM did it by itself, or when the account is gone. `href` is null when there is nothing to open. */
export type ActivityItem = { id: number; at: string; actor: string | null; what: string; subject: string | null; href: string | null };
export type ActivityPage = { items: ActivityItem[]; nextBeforeId: number | null };

const SETTING: Record<string, string> = {
  "prism.enabled": "PRISM on or off", "prism.sync_enabled": "synchronisation on or off", "prism.github.account_login": "trusted GitHub account", "prism.github.app_id": "GitHub App ID",
  "prism.docs.client_id": "OAuth client ID", "prism.docs.user_link_enabled": "GitHub account linking", "prism.sidebar_hidden": "sidebar entries",
};

type Json = Record<string, unknown>;
function read(json: string | null): Json {
  try {
    const v: unknown = json ? JSON.parse(json) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
  } catch {
    return {};
  }
}
const str = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 200) : null);
const num = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);

type Row = { id: number; createdAt: Date; action: string; resourceId: string | null; beforeState: string | null; afterState: string | null; details: string | null; user: { name: string } | null };

export function describeActivity(r: Row, people: ReadonlyMap<number, string> = new Map()): ActivityItem {
  const before = read(r.beforeState);
  const after = read(r.afterState);
  const details = read(r.details);
  const item = (what: string, subject: string | null = null, href: string | null = null): ActivityItem => ({ id: r.id, at: r.createdAt.toISOString(), actor: r.user?.name ?? null, what, subject, href });
  const repository = str(details.repository);
  const number = num(details.number);
  const id = r.resourceId && /^\d{1,10}$/.test(r.resourceId) ? r.resourceId : null;
  const onPullRequest = (what: string, tail = "") => item(what, repository && number !== null ? `${repository}#${number}` : null, id && `/prism/pull-requests/${id}${tail}`);
  const person = str(after.name) ?? str(before.name);

  switch (r.action as SecurityAction) {
    case "prism.config_changed": {
      const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].map((k) => SETTING[k] ?? k);
      return item("changed settings:", names.join(", ") || null);
    }
    case "prism.installation_changed":
      return item(`GitHub App installation is now ${str(after.status) ?? "changed"}`, str(details.account));
    case "prism.repository_onboarded": return item("onboarded", repository);
    case "prism.repository_disabled": return item("disabled", repository);
    case "prism.repository_removed": return item("no longer available on GitHub:", repository);
    case "prism.data_purged": return item(`deleted the stored data (${num(details.pullRequests) ?? 0} pull requests) of`, repository);
    case "prism.executor_set": {
      const name = people.get(num(after.executorPersonId) ?? 0);
      return onPullRequest(name ? `set ${name} as the person who did` : "set the person who did");
    }
    case "prism.executor_cleared": return onPullRequest("cleared the person who did");
    case "prism.executor_person_created": return item("added a person to choose from:", person);
    case "prism.executor_person_updated": return item("changed the person", person);
    case "prism.executor_person_deleted": return item("deleted the person", person);
    case "prism.note_created": return onPullRequest(details.reply === true ? "replied to a comment on" : "commented on");
    case "prism.note_edited": return onPullRequest("edited their comment on");
    case "prism.note_deleted": return onPullRequest("deleted their comment on");
    case "prism.note_resolved": return onPullRequest("resolved a thread on");
    case "prism.note_reopened": return onPullRequest("reopened a thread on");
    default: return item("made a change");
  }
}

/** Newest first. `beforeId` continues after an earlier page. */
export async function listActivity(q: { area?: ActivityArea; beforeId?: number; limit: number }): Promise<ActivityPage> {
  const actions = q.area ? AREA_ACTIONS[q.area] : Object.values(AREA_ACTIONS).flat();
  const rows = await prisma.auditLog.findMany({
    where: { category: "security", action: { in: [...actions] }, ...(q.beforeId ? { id: { lt: q.beforeId } } : {}) },
    orderBy: { id: "desc" },
    take: q.limit + 1, // one more than asked for tells whether there is a next page
    select: { id: true, createdAt: true, action: true, resourceId: true, beforeState: true, afterState: true, details: true, user: { select: { name: true } } },
  });
  const page = rows.slice(0, q.limit);
  const ids = [...new Set(page.filter((r) => r.action === "prism.executor_set").map((r) => num(read(r.afterState).executorPersonId)).filter((n) => n !== null))];
  const people = ids.length ? await prisma.prismExecutorPerson.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, user: { select: { name: true } } } }) : [];
  const names = new Map(people.map((p) => [p.id, p.user?.name ?? p.name]));
  return { items: page.map((r) => describeActivity(r, names)), nextBeforeId: rows.length > q.limit ? page[page.length - 1].id : null };
}
