/**
 * Strict argument parsing for the host-only commands. Unknown flags are errors (not ignored), so nobody can pass a credential
 * on a command line by habit and have it silently accepted: these commands take no secret as an argument, and a command line is
 * visible in the process list and in shell history.
 */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export function parseArgs<K extends string>(argv: string[], options: { values: readonly K[]; flags?: readonly string[] }): { values: Partial<Record<K, string>>; flags: Set<string> } {
  const values: Partial<Record<K, string>> = {};
  const flags = new Set<string>();
  const allowedFlags = new Set(options.flags ?? []);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new UsageError(`Unexpected argument "${arg.slice(0, 40)}".`);
    const name = arg.slice(2);
    if ((options.values as readonly string[]).includes(name)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`--${name} needs a value.`);
      if (name in values) throw new UsageError(`--${name} was given twice.`);
      values[name as K] = value;
    } else if (allowedFlags.has(name)) {
      flags.add(name);
    } else {
      throw new UsageError(`Unknown option --${name.slice(0, 40)}.`);
    }
  }
  return { values, flags };
}
