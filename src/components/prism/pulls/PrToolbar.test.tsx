import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// There is no DOM in these tests: the component is called as a function with a minimal useState, and its handlers are taken from the elements it returns.
const push = vi.fn();
const cells: unknown[] = [];
let at = 0;
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  useState: (initial: unknown) => {
    const i = at++;
    if (i >= cells.length) cells.push(initial);
    return [cells[i], (v: unknown) => { cells[i] = v; }];
  },
}));
const { default: PrToolbar } = await import("./PrToolbar");

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
const flat = (n: ReactNode): El[] => (Array.isArray(n) ? n.flatMap(flat) : isValidElement(n) ? [n as El, ...flat((n as El).props.children)] : []);
const facets = { repositories: [], authors: [], labels: [{ name: "bug", color: null, count: 1 }], assignees: [], executors: [] };
function draw(q: string) {
  let els: El[] = [];
  // twice: React renders again when state is set while rendering
  for (let i = 0; i < 2; i++) { at = 0; els = flat(PrToolbar({ basePath: "/prism", q, tab: "open", facets })); }
  const box = els.find((e) => e.props.id === "prism-search")!;
  const review = els.filter((e) => e.type === "select").find((e) => flat(e.props.children).some((o) => o.props.value === "approved"))!;
  return { box, review };
}
const change = (el: El, value: string) => (el.props.onChange as (e: unknown) => void)({ target: { value } });

beforeEach(() => { cells.length = 0; push.mockClear(); });

describe("PrToolbar", () => {
  it("picking a filter keeps text that was typed but not submitted", () => {
    change(draw("").box, "login bug");
    change(draw("").review, "approved");
    expect(push).toHaveBeenCalledWith("/prism?q=login+bug+review%3Aapproved");
    expect(draw("").box.props.value).toBe("login bug review:approved");
  });
  it("shows the applied search after Back or a tab link changed it, and leaves typing alone otherwise", () => {
    expect(draw("label:bug").box.props.value).toBe("label:bug");
    expect(draw("").box.props.value).toBe("");
    change(draw("").box, "typing");
    expect(draw("").box.props.value).toBe("typing");
  });
});
