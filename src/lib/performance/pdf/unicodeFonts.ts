import { readFile } from "node:fs/promises";
import path from "node:path";

// Noto Sans (SIL OFL 1.1) is bundled in assets/fonts and read from disk once per process. The Docker image gets the files
// through outputFileTracingIncludes in next.config.ts. If they cannot be read, the PDF is built without them and
// characters outside the built-in fonts keep showing as «U+XXXX» with a warning.

export type UnicodeFontBytes = { regular: Uint8Array; bold: Uint8Array; italic: Uint8Array };

const DIR = path.join(process.cwd(), "assets", "fonts");
let pending: Promise<UnicodeFontBytes | null> | null = null;

export function loadUnicodeFontBytes(): Promise<UnicodeFontBytes | null> {
  pending ??= (async () => {
    try {
      const [regular, bold, italic] = await Promise.all(["Regular", "Bold", "Italic"].map((name) => readFile(path.join(DIR, `NotoSans-${name}.ttf`))));
      return { regular, bold, italic };
    } catch (err) {
      console.warn("PDF Unicode fonts not found; using the built-in fonts only:", err);
      return null;
    }
  })();
  return pending;
}
