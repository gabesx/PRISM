import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";

/**
 * Explicit confirmation for a command that changes something: the operator must TYPE the thing being changed (an email address,
 * an IP address) back, at a terminal. There is deliberately no `--yes` shortcut and no way to pre-answer it from a pipe, a
 * script or a here-document: a human reads what is about to happen and types the subject.
 */
export type CliIo = { input: Readable & { isTTY?: boolean }; output: Writable & { isTTY?: boolean } };

export function isInteractive(io: CliIo): boolean {
  return Boolean(io.input.isTTY && io.output.isTTY);
}

export async function confirmByTyping(expected: string, io: CliIo, prompt?: string): Promise<boolean> {
  if (!isInteractive(io)) return false; // never proceed without a person at a terminal
  const rl = createInterface({ input: io.input, output: io.output, terminal: true });
  // Input that ends before an answer (Ctrl-D, a closed pipe, Ctrl-C) is a cancellation, not an error. question() does not
  // reliably settle in that case on every Node version, so it is raced against the interface closing.
  const closed = new Promise<boolean>((resolve) => rl.once("close", () => resolve(false)));
  const answered = rl
    .question(prompt ?? `Type  ${expected}  to confirm (anything else cancels): `)
    .then((answer) => answer.trim().toLowerCase() === expected.trim().toLowerCase())
    .catch(() => false);
  try {
    return await Promise.race([answered, closed]);
  } finally {
    rl.close();
  }
}
