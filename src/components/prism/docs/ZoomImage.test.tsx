import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ZoomImage from "./ZoomImage";

const html = (props: Partial<Parameters<typeof ZoomImage>[0]>) => renderToStaticMarkup(<ZoomImage src="/i.png" alt="" {...props} />);

describe("ZoomImage", () => {
  // A11Y-10: a Markdown image without alt text used to give a button named "Enlarge: ".
  it("names the enlarge button from the alt text, else the file name, else a generic word", () => {
    expect(html({ alt: "Architecture" })).toContain('aria-label="Enlarge: Architecture"');
    expect(html({ alt: "", name: "overview.png" })).toContain('aria-label="Enlarge: overview.png"');
    expect(html({ alt: "   ", name: "  " })).toContain('aria-label="Enlarge: image"');
    expect(html({ alt: "", name: "overview.png" })).not.toMatch(/aria-label="Enlarge: "/);
  });
  it("renders only the button until it is opened (no dialog in the page)", () => {
    expect(html({ alt: "x" })).not.toMatch(/<dialog|role="dialog"/);
  });
  // A11Y-04: guard against going back to a hand-built dialog. Focus containment, Escape and focus return are the native <dialog>'s job (MWG `dialog`).
  it("uses a native modal <dialog>, not role=dialog / aria-modal / a document keydown handler", () => {
    const src = readFileSync(new URL("./ZoomImage.tsx", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
    expect(src).toContain("<dialog");
    expect(src).toContain("showModal()");
    expect(src).not.toMatch(/role="dialog"|aria-modal/);
    expect(src).not.toContain('document.addEventListener("keydown"');
    expect(src).not.toContain("document.body.style.overflow");
  });
});
