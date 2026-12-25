import type { OnDemandFailure } from "../github/onDemand";

/** Why something read from GitHub when a tab is opened could not be shown. `what` completes "the read access it needs to ...". Never any text from GitHub. */
export const failureText = (reason: OnDemandFailure, what: string): string =>
  ({
    not_configured: "The GitHub connection is not configured on this server.",
    permissions: `PRISM does not currently hold the read access it needs to ${what}.`,
    rate_limited: "GitHub asked PRISM to wait (rate limit). Try again in a few minutes.",
    not_found: "GitHub no longer has this pull request or repository for PRISM.",
    unavailable: "GitHub could not be reached just now. Try again in a moment.",
  })[reason];
