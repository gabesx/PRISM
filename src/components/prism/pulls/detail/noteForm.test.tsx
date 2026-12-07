import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { NoteForm } = await import("./NoteForm");
const { MentionProvider } = await import("./MentionPeople");

describe("NoteForm @-mention picker", () => {
  it("offers the mention hint only when there is someone to mention", () => {
    const none = renderToStaticMarkup(<NoteForm pullRequestId={1} label="Add a comment…" submitLabel="Comment" />);
    expect(none).not.toContain("Type @ to mention");
    const some = renderToStaticMarkup(<MentionProvider people={[{ id: 2, name: "Rina Putri" }]}><NoteForm pullRequestId={1} label="Add a comment…" submitLabel="Comment" /></MentionProvider>);
    expect(some).toContain("Type @ to mention someone");
  });
  it("starts with the picker closed", () => {
    const h = renderToStaticMarkup(<MentionProvider people={[{ id: 2, name: "Rina Putri" }]}><NoteForm pullRequestId={1} label="x" submitLabel="Comment" /></MentionProvider>);
    expect(h).not.toContain('role="listbox"');
    expect(h).not.toContain('role="combobox"');
  });
});
