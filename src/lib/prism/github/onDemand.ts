import { prisma } from "@/lib/db";
import { loadAppCredentials } from "../appConfig";
import { forgetInstallationToken, installationToken, type FetchLike } from "./app";
import { PrismGithubError } from "./errors";
import { PrismReader } from "./reader";
import { parsePermissions, permissionVerdict } from "../health";

// Reads that happen WHEN SOMEONE OPENS A PAGE (commit lists, diffs): the same read-only installation token and guarded reader as the background sync, minted
// for the repository's installation. The caller has already authorised the person for this repository; this module only turns a repository id into a reader.

export type OnDemandFailure = "not_configured" | "permissions" | "rate_limited" | "not_found" | "unavailable";

export type ReaderResult = { ok: true; reader: PrismReader; fullName: string } | { ok: false; reason: OnDemandFailure };

export async function readerForRepository(repositoryId: number, deps: { fetch?: FetchLike; sleep?: (ms: number) => Promise<void>; now?: () => number } = {}): Promise<ReaderResult> {
  const creds = await loadAppCredentials();
  if (!creds.ok) return { ok: false, reason: "not_configured" };
  const repo = await prisma.prismRepository.findFirst({ where: { id: repositoryId, status: "onboarded", installation: { status: "active" } }, select: { fullName: true, installation: { select: { githubId: true, permissions: true } } } });
  if (!repo) return { ok: false, reason: "not_found" };
  if (permissionVerdict(parsePermissions(repo.installation.permissions)).matches !== "B") return { ok: false, reason: "permissions" };
  try {
    const token = await installationToken(repo.installation.githubId, { creds: creds.creds, fetch: deps.fetch, now: deps.now }, "B");
    return { ok: true, reader: new PrismReader(token, { fetch: deps.fetch, sleep: deps.sleep, requestLimit: 12, onUnauthorized: () => forgetInstallationToken(repo.installation.githubId) }), fullName: repo.fullName };
  } catch (e) {
    return { ok: false, reason: failureReason(e) };
  }
}

/** A GitHub failure as the short reason a page can show. Never the response, never a message. */
export function failureReason(e: unknown): OnDemandFailure {
  if (e instanceof PrismGithubError) {
    if (e.kind === "rate_limited") return "rate_limited";
    if (e.kind === "not_found") return "not_found";
    if (e.kind === "forbidden" || e.kind === "unauthorized") return "permissions";
  }
  return "unavailable";
}
