import { prisma } from "@/lib/db";
import { getGithubCreds, githubGraphqlFetch, type GithubCreds } from "./github";
import {
  buildGithubRosterMatchResult,
  normalizeEmail,
  type GithubIdentity,
  type MatchConflict,
  type MatchSuggestion,
  type RosterLite,
} from "./githubRosterMatch";

const ORG_MEMBER_QUERY = `
  query GithubOrgMembers($org: String!, $after: String) {
    organization(login: $org) {
      membersWithRole(first: 100, after: $after) {
        nodes {
          login
          databaseId
          email
          organizationVerifiedDomainEmails(login: $org)
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;

type GithubGraphqlMember = {
  login: string;
  databaseId: number | null;
  email: string | null;
  organizationVerifiedDomainEmails: string[] | null;
};

type GithubGraphqlPage = {
  data?: {
    organization?: {
      membersWithRole?: {
        nodes?: GithubGraphqlMember[];
        pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
      };
    } | null;
  };
};

function warningForGraphqlFailure(status: number | null, body: string): string {
  return humanizeGithubRosterWarning(body, status);
}

/** Turn raw GitHub API errors into actionable copy for the mapping UI. */
export function humanizeGithubRosterWarning(body: string, status: number | null = null): string {
  const lower = body.toLowerCase();
  if (
    lower.includes("resource not accessible by personal access token") ||
    (lower.includes("forbidden") && lower.includes("memberswithrole"))
  ) {
    return (
      "Your GitHub token cannot list org members. For automatic email suggestions, use a PAT with the read:org scope " +
      "(or connect GitHub via OAuth) and authorize SSO for your organization if required. " +
      "Until then, link logins manually below, or run SCM sync so commit-author emails can suggest matches."
    );
  }
  if (lower.includes("saml") || lower.includes("sso")) {
    return (
      "GitHub requires SSO authorization for this organization. Open your token settings on GitHub, " +
      "click Authorize next to the allofresh org, then refresh this page."
    );
  }
  const prefix = status == null ? "GitHub org lookup failed" : `GitHub org lookup failed (${status})`;
  if (!body) return prefix;
  if (body.length > 240) return `${prefix}: ${body.slice(0, 240)}…`;
  return `${prefix}: ${body}`;
}

// Safety valve only, same shape as the PR-fetch loop's page cap — 40 pages
// of 100 covers any real org (4,000 members) without risking a runaway loop
// on an unexpected GraphQL response shape.
const MAX_ORG_MEMBER_PAGES = 40;

export async function fetchGithubOrgMemberIdentities(
  creds: GithubCreds
): Promise<{ identities: GithubIdentity[]; warning: string | null }> {
  const identities: GithubIdentity[] = [];
  let after: string | null = null;

  try {
    for (let page = 0; page < MAX_ORG_MEMBER_PAGES; page++) {
      const response = await githubGraphqlFetch(creds, ORG_MEMBER_QUERY, {
        org: creds.org,
        after,
      });
      const body = await response.text();

      if (!response.ok) {
        return { identities: [], warning: warningForGraphqlFailure(response.status, body) };
      }

      let parsed: GithubGraphqlPage;
      try {
        parsed = JSON.parse(body) as GithubGraphqlPage;
      } catch {
        return { identities: [], warning: warningForGraphqlFailure(response.status, body) };
      }

      const members = parsed.data?.organization?.membersWithRole;
      if (!members) {
        return { identities: [], warning: warningForGraphqlFailure(response.status, body) };
      }

      for (const member of members.nodes ?? []) {
        if (!member.login) continue;
        // Keep members even when GitHub hides email — Unmatched can still link by login.
        const email = normalizeEmail(member.organizationVerifiedDomainEmails?.[0] ?? member.email);
        identities.push({
          login: member.login,
          userId: member.databaseId == null ? null : String(member.databaseId),
          email,
          source: "org",
        });
      }

      if (!members.pageInfo?.hasNextPage) {
        return { identities, warning: null };
      }
      if (!members.pageInfo.endCursor) {
        return {
          identities: [],
          warning: "GitHub GraphQL request failed: response omitted the next page cursor",
        };
      }
      after = members.pageInfo.endCursor;
    }
    return {
      identities,
      warning: `GitHub org member list truncated after ${MAX_ORG_MEMBER_PAGES * 100} members.`,
    };
  } catch (error) {
    return {
      identities: [],
      warning: warningForGraphqlFailure(null, error instanceof Error ? error.message : String(error)),
    };
  }
}

export async function loadCommitGithubIdentities(): Promise<GithubIdentity[]> {
  const rows = await prisma.scmActivity.findMany({
    where: {
      provider: "github",
      authorEmail: { not: null },
      authorHandle: { not: null },
      kind: "commit",
    },
    select: { authorEmail: true, authorHandle: true },
    distinct: ["authorEmail", "authorHandle"],
    orderBy: [{ authorHandle: "asc" }, { authorEmail: "asc" }],
  });

  return rows.flatMap((row) => {
    const email = normalizeEmail(row.authorEmail);
    if (!email || !row.authorHandle) return [];
    return [{ login: row.authorHandle, userId: null, email, source: "commit" as const }];
  });
}

/**
 * Where the roster stands on GitHub links, as three mutually exclusive groups.
 *
 * The mapping page used to show only the per-row work queue, so an admin
 * linking members one at a time could not tell whether they were nearly done
 * or barely started — nor separate "not linked yet" from "cannot be linked
 * without an email on the roster", which need different fixes.
 */
export type GithubRosterCoverage = {
  total: number;
  /** Has a githubLogin saved. */
  linked: number;
  /** No login yet, but has an email a match could key on. */
  unmatched: number;
  /** No login and no email — matching cannot even be attempted. */
  no_email: number;
  /** Linked ÷ total, 0–100, rounded. 0 when the roster is empty. */
  percent: number;
};

export function rosterCoverage(
  roster: readonly { email: string | null; githubLogin: string | null }[]
): GithubRosterCoverage {
  const total = roster.length;
  const linked = roster.filter((m) => Boolean(m.githubLogin)).length;
  const unlinked = roster.filter((m) => !m.githubLogin);
  const noEmail = unlinked.filter((m) => normalizeEmail(m.email) == null).length;
  return {
    total,
    linked,
    unmatched: unlinked.length - noEmail,
    no_email: noEmail,
    percent: total === 0 ? 0 : Math.round((linked / total) * 100),
  };
}

export async function buildGithubRosterMappingPayload(): Promise<{
  configured: boolean;
  warning: string | null;
  diagnostics: {
    org_identities: number;
    commit_identities: number;
    roster_total: number;
    roster_with_email: number;
    roster_unlinked: number;
  };
  coverage: GithubRosterCoverage;
  suggestions: MatchSuggestion[];
  linked: RosterLite[];
  unmatchedGithub: GithubIdentity[];
  unmatchedRoster: RosterLite[];
  conflicts: MatchConflict[];
}> {
  const creds = await getGithubCreds();
  if (!creds) {
    return {
      configured: false,
      warning: null,
      diagnostics: {
        org_identities: 0,
        commit_identities: 0,
        roster_total: 0,
        roster_with_email: 0,
        roster_unlinked: 0,
      },
      coverage: rosterCoverage([]),
      suggestions: [],
      linked: [],
      unmatchedGithub: [],
      unmatchedRoster: [],
      conflicts: [],
    };
  }

  const roster = await prisma.squadRosterMember.findMany({
    select: { id: true, name: true, email: true, githubLogin: true, githubUserId: true },
  });
  const org = await fetchGithubOrgMemberIdentities(creds).catch((error) => ({
    identities: [],
    warning: humanizeGithubRosterWarning(error instanceof Error ? error.message : String(error)),
  }));
  const commits = await loadCommitGithubIdentities();
  const match = buildGithubRosterMatchResult(roster, [...org.identities, ...commits]);

  return {
    configured: true,
    warning: org.warning,
    diagnostics: {
      org_identities: org.identities.length,
      commit_identities: commits.length,
      roster_total: roster.length,
      roster_with_email: roster.filter((m) => normalizeEmail(m.email) != null).length,
      roster_unlinked: roster.filter((m) => !m.githubLogin).length,
    },
    coverage: rosterCoverage(roster),
    ...match,
  };
}
