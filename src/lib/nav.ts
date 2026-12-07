// Navigation catalog: PRISM and its two settings pages.

export type NavItem = { label: string; href: string; hint?: string };
export type NavGroup = { id: string; label: string; items: NavItem[] };

/** Per-person page: link your own GitHub account so GitHub Docs lists what it can read. */
export const ACCOUNT_HREF = "/settings/account";

/** The pull request views, shown in the PRISM sidebar. */
const PRISM_ITEMS: NavItem[] = [
  { label: "Pull Request List", href: "/prism", hint: "Pull requests of your repositories" },
  { label: "Authored by me", href: "/prism/authored", hint: "Pull requests you opened" },
  { label: "Assigned to me", href: "/prism/assigned", hint: "Pull requests assigned to you" },
  { label: "Review Request", href: "/prism/review-requests", hint: "Pull requests waiting for your review" },
];

/** The dropdown only links into PRISM; the other pull request views live in the PRISM sidebar. */
const PRISM_DOCS_ITEM: NavItem = { label: "GitHub Docs", href: "/prism/docs", hint: "Markdown documents of your GitHub repositories" };

/** The header menus. */
export function buildPrismNav(): NavGroup[] {
  return [
    { id: "prism", label: "PRISM", items: [PRISM_ITEMS[0], PRISM_DOCS_ITEM] },
    {
      id: "settings",
      label: "Settings",
      items: [
        { label: "PRISM Integration", href: "/settings/prism", hint: "GitHub connection, repositories & GitHub Docs credentials" },
        { label: "My GitHub account", href: ACCOUNT_HREF, hint: "Link your own GitHub account for GitHub Docs" },
      ],
    },
  ];
}

/** Which header menu a path belongs to. */
export function resolveActiveGroup(pathname: string): string | undefined {
  if (pathname.startsWith("/settings")) return "settings";
  if (pathname === "/prism" || pathname.startsWith("/prism/")) return "prism";
  return undefined;
}
