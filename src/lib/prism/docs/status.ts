import { prisma } from "@/lib/db";
import { buildCallbackUrl, credentialState } from "./credentials";
import { docsInstallation } from "./installation";

// What an administrator sees about GitHub Docs setup (Settings > GitHub). Fixed codes and fixed sentences only: no value, no secret, no reason a
// secret could not be read. "Linked accounts" is reported on its own: zero is a perfectly valid state for a newly configured installation.

export type SetupIssueCode =
  | "encryption_key_missing"
  | "client_id_missing"
  | "client_id_invalid"
  | "client_secret_missing"
  | "client_secret_unreadable"
  | "public_url_invalid"
  | "origin_unavailable"
  | "account_not_chosen"
  | "installation_missing"
  | "contents_not_approved";

export const SETUP_ISSUE_TEXT: Record<SetupIssueCode, string> = {
  encryption_key_missing: "The settings encryption key is not available, so the client secret cannot be stored or read. An operator must set it for the web service.",
  client_id_missing: "The App's client ID is not saved yet.",
  client_id_invalid: "The saved client ID does not look like a GitHub App client ID (letters, digits, dots, dashes, underscores; 8 to 64 characters).",
  client_secret_missing: "The App's client secret is not saved yet.",
  client_secret_unreadable: "A client secret is saved but cannot be read (the encryption key changed or the value is damaged). Enter the secret again and save.",
  public_url_invalid: "The published address of this site (the APP_PUBLIC_URL deployment value) is set but invalid: it must be an https origin with no path. Fix it so the callback URL can be built.",
  origin_unavailable: "The callback URL cannot be built: no published address is configured and this request does not reveal one.",
  account_not_chosen: "No trusted GitHub organisation is chosen yet (Settings > PRISM Integration).",
  installation_missing: "The trusted organisation has no active PRISM GitHub App installation (Settings > PRISM Integration, Check now).",
  contents_not_approved: "The App does not hold Contents: Read-only on this installation yet. An organisation owner must approve it in GitHub; then press Check now in PRISM Integration.",
};

export type DocsSetupStatus = {
  ready: boolean;
  issues: { code: SetupIssueCode; message: string }[];
  clientId: "missing" | "invalid" | "set";
  clientSecret: "missing" | "unreadable" | "set";
  callbackUrl: string | null;
  /** People who have connected their own GitHub account (active connections). Independent of readiness. */
  linkedAccounts: number;
};

export async function docsSetupStatus(requestOrigin: string | null, env: NodeJS.ProcessEnv = process.env): Promise<DocsSetupStatus> {
  const [creds, inst, linkedAccounts] = await Promise.all([credentialState(), docsInstallation(), prisma.prismGithubConnection.count({ where: { status: "active" } })]);
  const callback = buildCallbackUrl(requestOrigin, env);
  const codes: SetupIssueCode[] = [];
  if (!creds.encryptionKey) codes.push("encryption_key_missing");
  if (creds.clientId === "missing") codes.push("client_id_missing");
  if (creds.clientId === "invalid") codes.push("client_id_invalid");
  if (creds.clientSecret === "missing") codes.push("client_secret_missing");
  if (creds.clientSecret === "unreadable") codes.push("client_secret_unreadable");
  if (!callback.ok) codes.push(callback.problem);
  if (inst.org === "") codes.push("account_not_chosen");
  else if (!inst.installation) codes.push("installation_missing");
  else if (!inst.installation.contentsGranted) codes.push("contents_not_approved");
  return {
    ready: codes.length === 0,
    issues: codes.map((code) => ({ code, message: SETUP_ISSUE_TEXT[code] })),
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
    callbackUrl: callback.ok ? callback.url : null,
    linkedAccounts,
  };
}
