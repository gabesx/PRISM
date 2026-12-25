import type { HealthSnapshot } from "@/lib/prism/installations";

export type SetupStep = { id: string; label: string; done: boolean; /** what to do, shown while it is not done */ todo: string; /** the part of the page where it is done */ href: string };

/** What it takes to get pull requests into PRISM, in order, read from the same snapshot as the cards below. Pure. */
export function setupSteps(h: HealthSnapshot): SetupStep[] {
  const active = h.installations.filter((i) => i.status === "active");
  const synced = h.sync.repositories;
  return [
    { id: "app", label: "GitHub App ID and private key", done: h.config.appId && h.config.privateKey, todo: "Save both below, from the App's page in GitHub.", href: "#prism.github.app_id" },
    { id: "webhook", label: "Webhook secret", done: h.config.webhookSecret, todo: "Save the same secret here and in the App's webhook settings, so changes arrive at once.", href: "#prism.github.webhook_secret" },
    { id: "account", label: "Trusted GitHub account", done: h.accountLogin !== "", todo: "Name the organisation or user whose installation PRISM may use.", href: "#prism-conn" },
    { id: "enabled", label: "PRISM switched on", done: h.enabled, todo: "Tick PRISM enabled.", href: "#prism-conn" },
    { id: "installed", label: "App installed on the account", done: active.length > 0, todo: "Install the App on the trusted account in GitHub, then press Check now.", href: "#prism-conn" },
    { id: "permissions", label: "Pull request permissions approved", done: active.some((i) => i.permissionSet === "B"), todo: "An organisation owner approves Pull requests, Checks and Commit statuses (read-only) in GitHub.", href: "#prism-conn" },
    { id: "repositories", label: "At least one repository onboarded", done: h.repositories.onboarded > 0, todo: "Onboard the repositories PRISM should show.", href: "#prism-repos" },
    { id: "sync", label: "Pull request sync switched on", done: h.sync.enabled, todo: "Tick Sync pull requests from GitHub.", href: "#prism-sync" },
    { id: "backfill", label: "First synchronisation finished", done: synced.length > 0 && synced.every((r) => r.backfillComplete), todo: "It runs by itself once sync is on. Until it finishes, lists and counts are incomplete.", href: "#prism-sync" },
  ];
}
