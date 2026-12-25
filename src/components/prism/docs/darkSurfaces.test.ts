import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The dark theme re-points the plain class `bg-white` only (globals.css). A variant such as focus:bg-white or bg-white/90 stays white under the light dark-theme text.
it("no reader component uses a white background the dark theme does not know", () => {
  const dir = "src/components/prism/docs";
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".tsx") && !n.includes(".test."))) {
    const found = (readFileSync(`${dir}/${f}`, "utf8").match(/[\w:[\]&-]*bg-white(\/\d+)?/g) ?? []).filter((c) => c !== "bg-white" && c !== "hover:bg-white/20"); // the picture viewer's bar is dark in both themes
    expect(found, f).toEqual([]);
  }
});
