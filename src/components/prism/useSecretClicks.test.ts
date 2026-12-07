import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("react", () => { const ref = { current: { count: 0, last: 0 } }; return { useRef: () => ref }; });
const { useSecretClicks: makeHandler } = await import("./useSecretClicks"); // not called as a hook here: React is mocked

describe("useSecretClicks", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); push.mockClear(); });
  afterEach(() => vi.useRealTimers());
  const click = (n: number, gap = 100) => { const f = makeHandler("/settings"); for (let i = 0; i < n; i++) { f(); vi.advanceTimersByTime(gap); } };

  it("navigates on the seventh quick click, not before", () => {
    click(6);
    expect(push).not.toHaveBeenCalled();
    click(1);
    expect(push).toHaveBeenCalledExactlyOnceWith("/settings");
  });
  it("starts over after a pause", () => {
    click(6, 3000);
    expect(push).not.toHaveBeenCalled();
  });
});
