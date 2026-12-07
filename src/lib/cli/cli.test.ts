import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { parseArgs, UsageError } from "./args";
import { confirmByTyping, isInteractive } from "./confirm";

describe("parseArgs (strict: no secret can arrive on a command line)", () => {
  const opts = { values: ["email", "reason"] as const };
  it("reads named values", () => expect(parseArgs(["--email", "a@b.c", "--reason", "because"], opts).values).toEqual({ email: "a@b.c", reason: "because" }));
  it.each([["--password", "hunter2"], ["--pass=hunter2"], ["hunter2"], ["--token", "x"], ["-p", "x"]])("rejects %j", (...argv) => {
    expect(() => parseArgs(argv.flat(), opts)).toThrow(UsageError);
  });
  it("rejects a missing value, a flag mistaken for a value, and a repeated option", () => {
    expect(() => parseArgs(["--email"], opts)).toThrow(/needs a value/);
    expect(() => parseArgs(["--email", "--reason", "x"], opts)).toThrow(/needs a value/);
    expect(() => parseArgs(["--email", "a", "--email", "b"], opts)).toThrow(/twice/);
  });
  it("does not offer --yes: there is no way to pre-answer a confirmation", () => {
    expect(() => parseArgs(["--yes"], opts)).toThrow(UsageError);
  });
});

function tty() {
  const input = new PassThrough() as PassThrough & { isTTY?: boolean };
  const output = new PassThrough() as PassThrough & { isTTY?: boolean };
  input.isTTY = true;
  output.isTTY = true;
  output.resume();
  return { input, output };
}

describe("confirmByTyping", () => {
  it("proceeds only when the subject is typed back (case and surrounding space aside)", async () => {
    const io = tty();
    const answer = confirmByTyping("boss@x.test", io);
    io.input.write("  BOSS@x.test \n");
    expect(await answer).toBe(true);
  });
  it.each(["", "y", "yes", "boss@x.tes", "boss@x.test extra"])("cancels on %j", async (typed) => {
    const io = tty();
    const answer = confirmByTyping("boss@x.test", io);
    io.input.write(`${typed}\n`);
    expect(await answer).toBe(false);
  });
  it("input that ends before an answer (Ctrl-D, a closed pipe) is a cancellation, not an error", async () => {
    const io = tty();
    const answer = confirmByTyping("boss@x.test", io);
    io.input.end();
    expect(await answer).toBe(false);
  });
  it("refuses outright when either side is not a terminal (a pipe, a script, a here-document cannot answer for the operator)", async () => {
    for (const [i, o] of [[false, true], [true, false], [false, false]]) {
      const io = tty();
      io.input.isTTY = i;
      io.output.isTTY = o;
      io.input.write("boss@x.test\n");
      expect(isInteractive(io)).toBe(false);
      expect(await confirmByTyping("boss@x.test", io)).toBe(false);
    }
  });
});
