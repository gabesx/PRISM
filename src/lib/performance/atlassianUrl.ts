/**
 * The Jira/Confluence site URL is admin-supplied and every sync sends Basic
 * auth to it, so an unrestricted value would ship the API token to any host
 * (or reach internal addresses). Cloud sites live on exactly one domain.
 */
export function isAtlassianSiteUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.hostname.endsWith(".atlassian.net") &&
    url.hostname.length > ".atlassian.net".length &&
    !url.username &&
    !url.password &&
    !url.port
  );
}

export const ATLASSIAN_URL_MESSAGE =
  "Site URL must be an https://<site>.atlassian.net address.";

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,19}-\d{1,9}$/;

/**
 * Link to a Jira issue, `https://<site>.atlassian.net/browse/KEY`, or null when the site is not a real Atlassian
 * cloud address or the key is not a Jira key. The site comes from a setting and the key from the database, so neither
 * is trusted to build a link that opens in someone's browser.
 */
export function jiraBrowseUrl(siteUrl: string | null | undefined, key: string | null | undefined): string | null {
  const site = String(siteUrl ?? "").trim().replace(/\/+$/, "");
  const issue = String(key ?? "").trim().toUpperCase();
  if (!site || !isAtlassianSiteUrl(site) || !ISSUE_KEY.test(issue)) return null;
  return `${new URL(site).origin}/browse/${issue}`;
}
