import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { mergeProjectSources, type JiraProjectRef } from "@/lib/performance/bugBudget";
import { getJiraCreds } from "@/lib/performance/jira";
import { listJiraProjects } from "@/lib/performance/jiraProjects";
import { requireSettingsPermission, settingsJson } from "@/lib/settingsGuard";

/**
 * "Fetch from Jira" (Momus: POST /api/settings/bug-budget/fetch-projects): the Jira project list merged with the projects already synced
 * into Performance (Jira's name wins). Read-only. If Jira cannot be reached the synced projects are still returned, with a warning, so the
 * button stays useful; the response says which source each part came from.
 */
export async function POST(req: NextRequest) {
  const gate = await requireSettingsPermission(req, { write: true });
  if ("response" in gate) return gate.response;

  try {
    const synced: JiraProjectRef[] = (await prisma.jiraProject.findMany({ where: { deletedAt: null }, select: { projectKey: true, name: true } })).map((p) => ({ key: p.projectKey, name: p.name }));
    let fromJira: JiraProjectRef[] = [];
    let warning: string | undefined;
    const creds = await getJiraCreds();
    if (!creds) {
      warning = "Jira is not configured or is disabled, so only projects already synced into Performance are listed.";
    } else {
      try {
        fromJira = await listJiraProjects(creds);
      } catch (error) {
        console.warn("Bug budget fetch-projects: Jira project search failed:", error);
        warning = "Jira could not be reached, so only projects already synced into Performance are listed.";
      }
    }
    const projects = mergeProjectSources(fromJira, synced);
    return settingsJson({ success: true, projects, jira_count: fromJira.length, synced_count: synced.length, ...(warning ? { warning } : {}), message: `Fetched ${projects.length} project${projects.length === 1 ? "" : "s"}` }, 200);
  } catch (error) {
    console.error("Bug budget fetch-projects failed:", error);
    return settingsJson({ success: false, message: "Failed to fetch projects." }, 500);
  }
}
