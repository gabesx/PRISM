import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { NotificationItem, NotificationPage } from "@/lib/prism/pulls/notifications";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { default: NotificationCentre, centreHref } = await import("./NotificationCentre");

const item = (id: number, over: Partial<NotificationItem> = {}): NotificationItem => ({ id, kind: "mention", read: false, createdAt: "2026-01-01T00:00:00Z", actor: "Rina", pullRequest: { id: 3, number: 5, title: "T", repository: "o/r" }, noteId: 9, onFiles: false, excerpt: "hello", ...over });
const html = (over: Partial<NotificationPage> = {}, unreadOnly = false) =>
  renderToStaticMarkup(<NotificationCentre result={{ unread: 1, total: 2, page: 1, pages: 1, items: [item(1), item(2, { read: true, kind: "checks_failed", noteId: null, actor: null })], ...over }} unreadOnly={unreadOnly} now={Date.parse("2026-01-02T00:00:00Z")} />);

describe("NotificationCentre", () => {
  it("offers to mark only the unread ones, each button naming its pull request", () => {
    expect(html().match(/aria-label="Mark as read: o\/r#5, T"/g)).toHaveLength(1);
  });
  it("marks the current filter and keeps it on the page links", () => {
    const h = html({ page: 2, pages: 3, total: 60 }, true);
    expect(h).toMatch(/aria-current="page"[^>]*>Unread/);
    expect(h).toContain('href="/prism/notifications?filter=unread&amp;page=3"');
    expect(h).toContain('href="/prism/notifications?filter=unread"');
  });
  it("says so when there is nothing, and has no page links for one page", () => {
    expect(html({ items: [], unread: 0, total: 0 }, true)).toContain("Nothing unread.");
    expect(html()).not.toContain("Pagination");
  });
  it("leaves the defaults out of the address", () => expect(centreHref(false)).toBe("/prism/notifications"));
});
