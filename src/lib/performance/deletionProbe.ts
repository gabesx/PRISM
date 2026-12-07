import { getJiraCreds } from "./jira";
import { createJiraProbe, type JiraProbe } from "./jiraExistence";

/** The Jira probe an administrator action uses for its live check; null when Jira is not configured. A seam so tests can fake Jira. */
export async function adminActionProbe(): Promise<JiraProbe | null> {
  const creds = await getJiraCreds();
  return creds ? createJiraProbe(creds) : null;
}
