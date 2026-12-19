import { UsageError } from "./errors.ts";

export interface ArgSpec {
  /** Flags that take a value: `--name value` or `--name=value`. */
  values?: string[];
  /** Flags that are switches: `--name`. */
  booleans?: string[];
}

export interface ParsedArgs {
  command: string | undefined;
  positionals: string[];
  flags: Map<string, string | true>;
}

/**
 * Minimal, strict argv parser. Unknown flags and missing values are usage
 * errors instead of being silently ignored.
 */
export function parseArgv(argv: string[], spec: ArgSpec = {}): ParsedArgs {
  const values = new Set(spec.values ?? []);
  const booleans = new Set(spec.booleans ?? []);
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  let command: string | undefined;
  let onlyPositionals = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!onlyPositionals && arg === "--") {
      onlyPositionals = true;
      continue;
    }
    if (!onlyPositionals && arg.startsWith("--")) {
      const raw = arg.slice(2);
      const eq = raw.indexOf("=");
      const name = eq === -1 ? raw : raw.slice(0, eq);
      const inline = eq === -1 ? undefined : raw.slice(eq + 1);
      if (name === "") throw new UsageError('empty option name "--"');
      if (booleans.has(name)) {
        if (inline !== undefined) throw new UsageError(`--${name} does not take a value`);
        flags.set(name, true);
      } else if (values.has(name)) {
        let value = inline;
        if (value === undefined) {
          // A following option is a forgotten value, not a value.
          const next = argv[i + 1];
          if (next === undefined || next.startsWith("--")) throw new UsageError(`--${name} needs a value`);
          value = next;
          i++;
        }
        flags.set(name, value);
      } else {
        throw new UsageError(`unknown option "--${name}" (see apiforge --help)`);
      }
      continue;
    }
    if (command === undefined) {
      command = arg;
    } else {
      positionals.push(arg);
    }
  }

  return { command, positionals, flags };
}

/** Read a flag as a string, or undefined when absent. */
export function flagValue(parsed: ParsedArgs, name: string): string | undefined {
  const value = parsed.flags.get(name);
  return typeof value === "string" ? value : undefined;
}

/** Read a flag as a boolean. */
export function flagBool(parsed: ParsedArgs, name: string): boolean {
  return parsed.flags.get(name) === true;
}

/** Parse an integer flag with bounds, throwing an actionable usage error. */
export function intFlag(
  parsed: ParsedArgs,
  name: string,
  options: { min: number; max: number; fallback?: number } = { min: 0, max: Number.MAX_SAFE_INTEGER },
): number | undefined {
  const raw = flagValue(parsed, name);
  if (raw === undefined) return options.fallback;
  if (!/^-?\d+$/.test(raw)) {
    throw new UsageError(`--${name} must be an integer, got "${raw}"`);
  }
  const value = Number(raw);
  if (value < options.min || value > options.max) {
    throw new UsageError(`--${name} must be between ${options.min} and ${options.max}, got ${value}`);
  }
  return value;
}
