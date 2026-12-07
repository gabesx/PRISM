import { jiraBrowseUrl } from "@/lib/performance/atlassianUrl";

/** A Jira key as a link that opens the issue in a new tab; plain text when there is no valid Jira site to link to. */
export function JiraKey({ base, issueKey, className = "" }: { base: string | null; issueKey: string; className?: string }) {
  const href = jiraBrowseUrl(base, issueKey);
  if (!href) return <span className={className}>{issueKey}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={`Open ${issueKey} in Jira`}
      className={`text-blue-700 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 ${className}`}
    >
      {issueKey}
      <span className="sr-only"> (opens in Jira in a new tab)</span>
    </a>
  );
}
