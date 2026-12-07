// Stage 3B-2 (pure): changelog histories -> storable event rows. Timestamps are Jira's own history times, never observation times.
import { extractSprintEvents, type ChangelogHistory, type SprintEvent } from "./sprintHistory";

export type FieldKey = "status" | "resolution" | "story_points" | "story_point_estimate";
export type FieldEvent = { historyId: string; itemIndex: number; fieldKey: FieldKey; from: string | null; to: string | null; at: string };
export type EventSource = "changelog_endpoint" | "changelog_expand";

export type FieldIds = { storyPoints?: string | null; storyPointEstimate?: string | null; sprint?: string | null };

const NUMERIC_ID = /^\d{1,18}$/;

/** Only histories Jira gave a numeric id and a parseable time can be keyed and ordered; the rest are counted, not stored. */
export function usableHistories(histories: ChangelogHistory[]): { usable: ChangelogHistory[]; skipped: number } {
  const usable = histories.filter((h) => NUMERIC_ID.test(String(h.id)) && Number.isFinite(Date.parse(h.created)));
  return { usable, skipped: histories.length - usable.length };
}

/** Status, resolution and story-point changes in order. `from`/`to` are the display strings Jira wrote (names, not ids). */
export function extractFieldEvents(histories: ChangelogHistory[], ids: FieldIds = {}): FieldEvent[] {
  const out: FieldEvent[] = [];
  const keyFor = (item: { field?: string; fieldId?: string }): FieldKey | null => {
    if (item.fieldId === "status" || item.field === "status") return "status";
    if (item.fieldId === "resolution" || item.field === "resolution") return "resolution";
    if (ids.storyPoints && item.fieldId === ids.storyPoints) return "story_points";
    if (ids.storyPointEstimate && item.fieldId === ids.storyPointEstimate) return "story_point_estimate";
    return null;
  };
  for (const h of usableHistories(histories).usable) {
    (h.items ?? []).forEach((raw, index) => {
      const item = raw as Record<string, unknown>;
      const fieldKey = keyFor(item as { field?: string; fieldId?: string });
      if (!fieldKey) return;
      const isPoints = fieldKey === "story_points" || fieldKey === "story_point_estimate";
      // Own string properties only: a missing "toString" key must not resolve to Object.prototype.toString.
      const own = (k: string): string | null => (Object.prototype.hasOwnProperty.call(item, k) && typeof item[k] === "string" ? (item[k] as string) : null);
      // Points arrive as numbers in from/to (fromString is often null); status and resolution are read by name.
      const from = isPoints ? (own("fromString") ?? own("from")) : own("fromString");
      const to = isPoints ? (own("toString") ?? own("to")) : own("toString");
      out.push({ historyId: h.id, itemIndex: index, fieldKey, from, to, at: new Date(h.created).toISOString() });
    });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || Number(a.historyId) - Number(b.historyId) || a.itemIndex - b.itemIndex);
}

export type IssueEvents = { sprint: SprintEvent[]; fields: FieldEvent[]; skippedHistories: number };

export function eventsFromHistories(histories: ChangelogHistory[], ids: FieldIds = {}): IssueEvents {
  const { usable, skipped } = usableHistories(histories);
  return { sprint: extractSprintEvents(usable, ids.sprint ?? "customfield_10020"), fields: extractFieldEvents(usable, ids), skippedHistories: skipped };
}
