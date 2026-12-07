import { round2, type PersonCapacity, type SquadCapacity } from "./calc";

// "All squads": pure, client-safe helpers. No server imports, so the UI and the routes share one sentinel and one aggregation rule.

/** URL / API value for "every squad the viewer may see". A real squad can never be named this (membership validation rejects it). */
export const ALL_SQUADS = "__all__";
/** Upper bound on squads computed in one request. Beyond it the result says so and is marked incomplete. */
export const MAX_ALL_SQUADS = 60;
/** Squads computed in parallel. */
export const ALL_SQUADS_CONCURRENCY = 4;

export const isAllSquads = (s: string | null | undefined): boolean => s === ALL_SQUADS;

export type AllSquadRowStatus = "complete" | "incomplete" | "empty" | "hidden";

export type AllSquadRow = {
  squad: string;
  members: number;
  availableDays: number;
  availableHours: number;
  nonDeliveryHours: number;
  deliveryHours: number;
  complete: boolean;
  /** hidden: too few members to report to a viewer without individual access (no figures). empty: no members in the period. */
  status: AllSquadRowStatus;
  suppressed: boolean;
};

export type AllSquadsTotals = {
  /** Distinct people (a person split across squads is one member). */
  members: number;
  knownMembers: number;
  partialMembers: number;
  unknownMembers: number;
  availableDays: number;
  availableHours: number;
  nonDeliveryHours: number;
  deliveryHours: number;
  /** True only when every squad is complete, none is hidden, and the squad list was not truncated. Otherwise the hours are a lower bound. */
  complete: boolean;
  zeroCapacity: boolean;
};

export type AllSquadsView = {
  all: true;
  period: { start: string; end: string };
  generatedAt: string;
  restricted: boolean;
  /** Squads listed to the viewer, and how many were computed (the rest are left out when over MAX_ALL_SQUADS). */
  squadCount: number;
  truncated: boolean;
  /** Squads left out of the totals because they are too small to report to this viewer. */
  hiddenSquads: number;
  squads: AllSquadRow[];
  totals: AllSquadsTotals;
};

/** One squad's contribution: its row figures plus (only when reportable) the people used for the distinct-member count. */
export type SquadPart = { squad: string; suppressed: boolean; totals: SquadCapacity["totals"]; people: Pick<PersonCapacity, "jiraUserId" | "status">[] };

const RANK: Record<string, number> = { known: 1, partial: 2, unknown: 3 };

/**
 * Overall figures = the SUM of the per-squad figures. Hours are already squad-share weighted, so a person at 50/50 across two squads adds each half once.
 * Member counts are distinct people (worst status wins). Squads are sorted alphabetically (never ranked). Hidden (small-group) squads contribute nothing
 * to any total, so the total cannot be used to back out a hidden squad's figure; they make the result incomplete instead. Nothing is converted from
 * story points; unknown is never added as zero.
 */
export function aggregateSquads(parts: SquadPart[], opts: { squadCount?: number } = {}): { squads: AllSquadRow[]; totals: AllSquadsTotals; hiddenSquads: number } {
  const sorted = [...parts].sort((a, b) => a.squad.localeCompare(b.squad));
  const squads: AllSquadRow[] = [];
  const worst = new Map<number, string>();
  let days = 0, avail = 0, nonDel = 0, del = 0, hidden = 0, incomplete = false;
  for (const p of sorted) {
    const t = p.totals;
    if (p.suppressed) {
      hidden++;
      squads.push({ squad: p.squad, members: 0, availableDays: 0, availableHours: 0, nonDeliveryHours: 0, deliveryHours: 0, complete: false, status: "hidden", suppressed: true });
      continue;
    }
    const empty = t.members === 0;
    const status: AllSquadRowStatus = empty ? "empty" : t.complete ? "complete" : "incomplete";
    if (status === "incomplete") incomplete = true;
    squads.push({ squad: p.squad, members: t.members, availableDays: t.availableDays, availableHours: t.availableHours, nonDeliveryHours: t.nonDeliveryHours, deliveryHours: t.deliveryHours, complete: empty ? true : t.complete, status, suppressed: false });
    days += t.availableDays; avail += t.availableHours; nonDel += t.nonDeliveryHours; del += t.deliveryHours;
    for (const person of p.people) {
      if (person.status === "not_member") continue;
      const prev = worst.get(person.jiraUserId);
      if (!prev || RANK[person.status] > RANK[prev]) worst.set(person.jiraUserId, person.status);
    }
  }
  const statuses = [...worst.values()];
  const members = statuses.length;
  const truncated = opts.squadCount !== undefined && opts.squadCount > parts.length;
  const complete = members > 0 && !incomplete && hidden === 0 && !truncated;
  const deliveryHours = round2(del);
  return {
    squads,
    hiddenSquads: hidden,
    totals: {
      members,
      knownMembers: statuses.filter((s) => s === "known").length,
      partialMembers: statuses.filter((s) => s === "partial").length,
      unknownMembers: statuses.filter((s) => s === "unknown").length,
      availableDays: round2(days), availableHours: round2(avail), nonDeliveryHours: round2(nonDel), deliveryHours,
      complete,
      zeroCapacity: complete && deliveryHours <= 0,
    },
  };
}
