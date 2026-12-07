// Wording for the identity states of the personal views. Pure (no database), so server and client components may both import it.
export const IDENTITY_MESSAGES: Record<"no_roster_match" | "roster_without_github", string> = {
  no_roster_match: "Your account is not linked to a Team Roster person. An administrator links accounts to the roster by email (Settings > Team Roster).",
  roster_without_github: "You are on the Team Roster, but no GitHub login is set for you. Ask an administrator to set it in Settings > Team Roster (GitHub link).",
};
