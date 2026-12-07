// Tribe choices and coverage on the Projects tab (client-safe).

/** The tribe filter value that means "people with no tribe". Not a real tribe name (never typed by hand). */
export const NO_TRIBE = "__no_tribe__";

/**
 * What the viewer is looking at, counted only from the people they are allowed to see. `restricted` says the list is cut down by the
 * viewer's scope; nobody outside the scope is counted or named.
 */
export type TribeCoverage = {
  /** People the viewer can see (merged accounts count once). */
  visiblePeople: number;
  withTribe: number;
  withoutTribe: number;
  /** The viewer's scope hides part of the organisation. */
  restricted: boolean;
  /** People in the current selection. */
  selectedPeople: number;
  /** Of the current selection, how many have no stored workload profile (no First Join / Resign Date: counted as there all year). */
  selectedWithoutProfile: number;
  /** Of the members on the form, how many have no assigned issue in the year. */
  selectedWithoutIssues: number;
};

/** The notes to show above the form: each is a plain sentence, none when there is nothing to say. */
export function coverageNotes(c: TribeCoverage, tribe: string, year?: number): string[] {
  const notes: string[] = [];
  if (c.restricted) notes.push(`Your access shows ${c.visiblePeople} ${c.visiblePeople === 1 ? "person" : "people"}. Figures cover only them, not the whole organisation.`);
  if (c.visiblePeople > 0 && c.withoutTribe > 0) {
    const pct = Math.round((c.withoutTribe / c.visiblePeople) * 100);
    notes.push(
      tribe === NO_TRIBE
        ? `Showing the ${c.withoutTribe} ${c.withoutTribe === 1 ? "person" : "people"} with no tribe assigned.`
        : `${c.withoutTribe} of ${c.visiblePeople} people (${pct}%) have no tribe, so they are not in any tribe's figures${tribe ? "" : " but are in All tribes"}. Choose "No tribe" to see them.`
    );
  }
  if (c.selectedWithoutProfile > 0) {
    notes.push(`${c.selectedWithoutProfile} of ${c.selectedPeople} people here have no workload profile: with no First Join or Resign Date they count as employed all year.`);
  }
  if (c.selectedWithoutIssues > 0) {
    notes.push(
      `${c.selectedWithoutIssues} ${c.selectedWithoutIssues === 1 ? "person has" : "people have"} no assigned issue${year ? ` in ${year}` : ""}. They still count as members, at full headcount, in man power and Workload %.`
    );
  }
  return notes;
}
