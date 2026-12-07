import {
  sanitizeProfile,
  sanitizeProjectEntries,
  sanitizeSectionRows,
  type Profile,
  type ProjectEntries,
  type SectionRows,
} from "./workloadAnalysis";

/**
 * The first version of Workload Analysis kept everything as JSON in the
 * settings table, under
 *   workload_analysis.person.<jiraUserId>            → Profile
 *   workload_analysis.sections.<jiraUserId>          → SectionRows
 *   workload_analysis.project.<jiraUserId>.<year>    → ProjectEntries
 * This reads those rows back so the one-off copy script can move them into the
 * real tables. Unparseable or unrecognised rows are reported, never guessed at.
 */
export type LegacyData = {
  profiles: Map<number, Profile>;
  sections: Map<number, SectionRows>;
  projects: { jiraUserId: number; year: number; entries: ProjectEntries }[];
  unreadable: string[];
};

const PERSON = /^workload_analysis\.person\.(\d+)$/;
const SECTIONS = /^workload_analysis\.sections\.(\d+)$/;
const PROJECT = /^workload_analysis\.project\.(\d+)\.(\d{4})$/;

export function readLegacySettings(rows: { key: string; value: string }[]): LegacyData {
  const out: LegacyData = { profiles: new Map(), sections: new Map(), projects: [], unreadable: [] };
  for (const { key, value } of rows) {
    const person = PERSON.exec(key);
    const sections = SECTIONS.exec(key);
    const project = PROJECT.exec(key);
    if (!person && !sections && !project) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      out.unreadable.push(key);
      continue;
    }
    if (person) out.profiles.set(Number(person[1]), sanitizeProfile(parsed));
    else if (sections) out.sections.set(Number(sections[1]), sanitizeSectionRows(parsed));
    else if (project) out.projects.push({ jiraUserId: Number(project[1]), year: Number(project[2]), entries: sanitizeProjectEntries(parsed) });
  }
  return out;
}
