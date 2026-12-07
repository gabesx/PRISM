// Stage 3B core (pure, no database, no network): turn Jira changelog histories into sprint-membership events and intervals, and
// define "delivered". Decisions it encodes (approved):
//  - events are ordered by (created, numeric history id): the id breaks ties inside one timestamp;
//  - a sprint an issue is in but has no event for was joined at ISSUE CREATION (Jira writes no event for issues created in a sprint);
//  - delivered = status category Done AND a resolution outside the cancel family; cancelled work leaves the denominator.

export type ChangelogItem = { field?: string; fieldId?: string; from?: string | null; to?: string | null };
export type ChangelogHistory = { id: string; created: string; items?: ChangelogItem[] };

export type SprintEvent = { historyId: string; at: string; sprintId: number; action: "added" | "removed" };

const idList = (v: string | null | undefined): Set<number> => {
  const out = new Set<number>();
  for (const part of String(v ?? "").split(",")) {
    const t = part.trim();
    if (/^\d{1,9}$/.test(t)) out.add(Number(t));
  }
  return out;
};

const historyOrder = (a: ChangelogHistory, b: ChangelogHistory) => {
  const d = Date.parse(a.created) - Date.parse(b.created);
  if (d !== 0) return d;
  const x = Number(a.id), y = Number(b.id);
  return Number.isFinite(x) && Number.isFinite(y) ? x - y : a.id.localeCompare(b.id);
};

/** Sprint added/removed events from one issue's changelog, oldest first. Histories with an unparseable date are skipped. */
export function extractSprintEvents(histories: ChangelogHistory[], sprintFieldId = "customfield_10020"): SprintEvent[] {
  const events: SprintEvent[] = [];
  for (const h of [...histories].filter((x) => Number.isFinite(Date.parse(x.created))).sort(historyOrder)) {
    for (const item of h.items ?? []) {
      if (item.fieldId !== sprintFieldId && item.field !== "Sprint") continue;
      const from = idList(item.from), to = idList(item.to);
      const at = new Date(h.created).toISOString();
      for (const id of [...to].filter((s) => !from.has(s)).sort((a, b) => a - b)) events.push({ historyId: h.id, at, sprintId: id, action: "added" });
      for (const id of [...from].filter((s) => !to.has(s)).sort((a, b) => a - b)) events.push({ historyId: h.id, at, sprintId: id, action: "removed" });
    }
  }
  return events;
}

export type Interval = { sprintId: number; from: string; to: string | null; inferredStart: boolean };

/**
 * Membership intervals per sprint. `currentSprintIds` is what the issue reports now. A sprint with no event, or whose first event is a
 * removal, was joined at creation. A sprint still open at the end that the issue no longer reports (history truncated or stale) is
 * left open: the caller decides, we never invent an end.
 */
export function buildIntervals(events: SprintEvent[], createdAt: string, currentSprintIds: Iterable<number>): Interval[] {
  const created = new Date(createdAt).toISOString();
  const bySprint = new Map<number, SprintEvent[]>();
  for (const e of events) bySprint.set(e.sprintId, [...(bySprint.get(e.sprintId) ?? []), e]);
  for (const id of currentSprintIds) if (!bySprint.has(id)) bySprint.set(id, []);

  const out: Interval[] = [];
  for (const [sprintId, evs] of bySprint) {
    let open: { from: string; inferred: boolean } | null = null;
    if (evs.length === 0 || evs[0].action === "removed") open = { from: created, inferred: true };
    for (const e of evs) {
      if (e.action === "added") {
        if (!open) open = { from: e.at, inferred: false };
      } else if (open) {
        out.push({ sprintId, from: open.from, to: e.at, inferredStart: open.inferred });
        open = null;
      }
    }
    if (open) out.push({ sprintId, from: open.from, to: null, inferredStart: open.inferred });
  }
  return out.sort((a, b) => a.sprintId - b.sprintId || Date.parse(a.from) - Date.parse(b.from));
}

export type SprintScope = { committed: boolean; addedAfterStart: boolean; removedBeforeComplete: boolean; memberAtComplete: boolean };

/** How one issue relates to one sprint, from its intervals in that sprint. Times are ISO strings; `complete` null means still running. */
export function classifyForSprint(intervals: Interval[], start: string, complete: string | null): SprintScope {
  const s = Date.parse(start), c = complete === null ? Infinity : Date.parse(complete);
  const within = (i: Interval, t: number) => Date.parse(i.from) <= t && (i.to === null || Date.parse(i.to) > t);
  const committed = intervals.some((i) => within(i, s));
  const memberAtComplete = intervals.some((i) => within(i, c === Infinity ? Date.now() : c));
  const addedAfterStart = !committed && intervals.some((i) => Date.parse(i.from) > s && Date.parse(i.from) <= c);
  const removedBeforeComplete = !memberAtComplete && intervals.some((i) => i.to !== null && Date.parse(i.to) > s && Date.parse(i.to) <= c);
  return { committed, addedAfterStart, removedBeforeComplete, memberAtComplete };
}

// ---- Delivered -------------------------------------------------------------------------------------------------------------

/** Resolutions that mean the work was abandoned rather than finished. Matched on the normalised name. */
export const CANCEL_RESOLUTIONS: readonly string[] = ["won't do", "wont do", "won't fix", "wont fix", "cannot reproduce", "duplicate", "cancelled", "canceled", "declined", "rejected", "obsolete", "invalid", "incomplete", "not a bug", "abandoned"];

export type DeliveryState = "delivered" | "cancelled" | "not_done" | "ambiguous";

const norm = (s: string) => s.replace(/[’‘`]/g, "'").trim().toLowerCase();

/**
 * delivered: Done category with a real resolution. cancelled: Done category with a cancel-family resolution (leaves the denominator).
 * not_done: any other category. ambiguous: Done category with NO resolution: reported separately, never counted as delivered.
 */
export function deliveryState(input: { statusCategory: string | null | undefined; resolution: string | null | undefined }): DeliveryState {
  if (norm(input.statusCategory ?? "") !== "done") return "not_done";
  const r = norm(input.resolution ?? "");
  if (!r) return "ambiguous";
  return CANCEL_RESOLUTIONS.includes(r) ? "cancelled" : "delivered";
}
