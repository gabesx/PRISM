import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));
const { default: NotificationBell } = await import("./NotificationBell");
const { notificationHref, notificationText } = await import("./NotificationLink");

describe("NotificationBell", () => {
  it("renders a closed bell button first (the list opens on click and loads after mount)", () => {
    const h = renderToStaticMarkup(<NotificationBell />);
    expect(h).toContain('aria-label="Notifications"');
    expect(h).not.toContain("aria-haspopup"); // the panel is a region, not a menu: aria-haspopup="true" would announce a menu that is not there (A11Y-08)
    expect(h).toContain('aria-expanded="false"');
    expect(h).not.toContain('role="region"');
  });
  it("links to the comment: the Files tab for a line comment, the conversation otherwise, with the note anchor", () => {
    const pullRequest = { id: 133, number: 5, title: "T", repository: "allofresh/alpha" };
    expect(notificationHref({ kind: "mention", pullRequest, onFiles: false, noteId: 9 })).toBe("/prism/pull-requests/133#note-9");
    expect(notificationHref({ kind: "mention", pullRequest, onFiles: true, noteId: 9 })).toBe("/prism/pull-requests/133/files#note-9");
  });
  it("links to the pull request when there is no comment, and to its checks when they failed", () => {
    const pullRequest = { id: 133, number: 5, title: "T", repository: "allofresh/alpha" };
    expect(notificationHref({ kind: "executor", pullRequest, onFiles: false, noteId: null })).toBe("/prism/pull-requests/133");
    expect(notificationHref({ kind: "review_requested", pullRequest, onFiles: false, noteId: null })).toBe("/prism/pull-requests/133");
    expect(notificationHref({ kind: "checks_failed", pullRequest, onFiles: false, noteId: null })).toBe("/prism/pull-requests/133/checks");
  });
  it("names nobody for what came from GitHub, and says Someone for an account that is gone", () => {
    expect(notificationText({ kind: "checks_failed", actor: null }).who).toBeNull();
    expect(notificationText({ kind: "review_requested", actor: null }).who).toBeNull();
    expect(notificationText({ kind: "mention", actor: null }).who).toBe("Someone");
    expect(notificationText({ kind: "executor", actor: "Rina" })).toEqual({ who: "Rina", what: "set you as the person who did" });
  });
});
