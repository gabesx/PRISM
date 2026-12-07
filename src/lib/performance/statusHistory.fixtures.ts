// Test data only. Status histories copied from the Jira changelog of the OPUS reference issues (timestamps as Jira writes them, +0700).
// Production code never reads these: expected durations in tests are computed from these timestamps, not hard-coded into the app.
export type Hist = { id: string; created: string; items: Record<string, unknown>[] };

export const statusHistory = (id: string, created: string, from: string, to: string): Hist => ({
  id,
  created,
  items: [{ field: "assignee", fieldId: "assignee" }, { field: "status", fieldId: "status", fromString: from, toString: to }],
});
const noise = (id: string, created: string): Hist => ({ id, created, items: [{ field: "labels", fieldId: "labels", fromString: "", toString: "x" }] });

export const OPUS_2257 = [noise("776812", "2026-11-13T08:40:31.129+0700"), statusHistory("776895", "2026-11-13T09:18:45.832+0700", "To Do", "In Progress"), statusHistory("777121", "2026-11-13T11:20:38.479+0700", "In Progress", "In review")];
export const OPUS_2260 = [noise("777955", "2026-11-16T09:56:43.456+0700"), statusHistory("777956", "2026-11-16T09:56:45.602+0700", "To Do", "In Progress"), statusHistory("778241", "2026-11-16T11:00:39.247+0700", "In Progress", "In review")];
export const OPUS_2256 = [statusHistory("776756", "2026-11-13T07:39:04.797+0700", "To Do", "In Progress"), statusHistory("776810", "2026-11-13T08:40:17.107+0700", "In Progress", "In review")];
export const OPUS_2261 = [statusHistory("777963", "2026-11-16T09:58:29.170+0700", "To Do", "In Progress"), statusHistory("778341", "2026-11-16T12:04:42.840+0700", "In Progress", "In review")];
// OPUS-2258 / OPUS-2259: three histories each (link, summary, assignee); no status change, still To Do.
export const OPUS_2258 = [noise("776679", "2026-11-13T06:48:58.433+0700"), noise("776686", "2026-11-13T06:50:47.612+0700"), noise("776718", "2026-11-13T06:57:31.098+0700")];
export const OPUS_2259 = [noise("776682", "2026-11-13T06:49:00.530+0700"), noise("776687", "2026-11-13T06:50:54.669+0700"), noise("776719", "2026-11-13T06:57:33.354+0700")];

// Jira ids as the issue API returns them.
export const JIRA_ID = { "OPUS-2256": "80967", "OPUS-2257": "80968", "OPUS-2258": "80969", "OPUS-2259": "80970", "OPUS-2260": "80971", "OPUS-2261": "80972" } as const;
