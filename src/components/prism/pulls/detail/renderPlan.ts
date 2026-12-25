import type { ChangedFile } from "@/lib/prism/pulls/detail";
import { parsePatch } from "@/lib/prism/pulls/diff";

export const LARGE_FILE_LINES = 1500; // a file with more diff lines is shown only when asked for (`show`)
export const RENDER_BUDGET_LINES = 6000; // total diff lines rendered on one page; later files wait for `show`

/**
 * Which files are rendered now and which wait for a click: a file with more than LARGE_FILE_LINES diff lines, or one that would push the page past
 * RENDER_BUDGET_LINES, is withheld unless it was asked for with `show`. Pure; computed before rendering.
 */
export function planRender(files: ChangedFile[], show: string[]): Map<string, { parsed: ReturnType<typeof parsePatch> | null; lineCount: number; withheld: boolean }> {
  let budget = RENDER_BUDGET_LINES;
  const out = new Map<string, { parsed: ReturnType<typeof parsePatch> | null; lineCount: number; withheld: boolean }>();
  for (const f of files) {
    const parsed = f.patch ? parsePatch(f.patch) : null;
    const lineCount = parsed?.lines.length ?? 0;
    const withheld = parsed !== null && !show.includes(f.anchor) && (lineCount > LARGE_FILE_LINES || lineCount > budget);
    if (parsed && !withheld) budget -= lineCount;
    out.set(f.anchor, { parsed, lineCount, withheld });
  }
  return out;
}
