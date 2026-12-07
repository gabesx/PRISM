import { jiraFetch, type JiraCreds } from "./jira";
import type { JiraProjectRef } from "./bugBudget";

/**
 * Projects visible to the Jira account (paginated project search). Port of Momus's JiraClient.listProjects, used by the
 * Project Budget & Mapping "Fetch from Jira". Read-only: it only GETs `/rest/api/3/project/search`.
 */
export async function listJiraProjects(creds: JiraCreds): Promise<JiraProjectRef[]> {
  const projects: JiraProjectRef[] = [];
  let startAt = 0;
  const maxResults = 50;
  for (let page = 0; page < 100; page++) {
    const res = await jiraFetch(creds, `/rest/api/3/project/search?startAt=${startAt}&maxResults=${maxResults}`);
    if (!res.ok) throw new Error(`Jira project search failed (${res.status})`);
    const data = (await res.json()) as { values?: { key?: string; name?: string }[]; isLast?: boolean; total?: number };
    for (const p of data.values ?? []) {
      if (typeof p.key === "string" && p.key.trim()) projects.push({ key: p.key.trim(), name: (p.name ?? p.key).trim() || p.key });
    }
    if (data.isLast || !data.values?.length) break;
    startAt += maxResults;
    if (typeof data.total === "number" && startAt >= data.total) break;
  }
  return projects.sort((a, b) => a.key.localeCompare(b.key));
}
