#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { flagBool, flagValue, intFlag, parseArgv } from "./args.ts";
import { AppError, UsageError } from "./errors.ts";
import { generateSeed } from "./fake.ts";
import { loadPersistedState, persistStore } from "./persist.ts";
import { startMockServer } from "./server.ts";
import { readSpecFile } from "./spec.ts";
import { Store } from "./store.ts";
import { watchSpec } from "./watch.ts";

const HELP = `apiforge - spin up a mock REST API from a JSON spec

Usage:
  apiforge serve <spec.json> [options]
  apiforge check <spec.json>
  apiforge seed <spec.json> --resource <name> [options]
  apiforge --help | --version

Commands:
  serve   Start a mock REST API from the spec using node:http.
  check   Validate a spec file and report every problem found.
  seed    Generate realistic seed data for one resource and print the
          updated spec to stdout.

serve options:
  --port <n>      Port to listen on (default 4400; 0 picks a free port).
  --delay <ms>    Artificial latency added to every response (default 0).
  --cors          Send permissive CORS headers and answer OPTIONS preflights.
  --persist <f>   Load state from f at startup and save it after every mutation.
  --reset         Ignore saved state and reseed from the spec.
  --watch         Re-read the spec when the file changes; data for resources
                  that still exist is kept, new resources start from their seeds.

seed options:
  --resource <n>  Resource to fill (required).
  --count <n>     Number of records to generate (default 10).
  --seed <n>      Generator seed for deterministic output.

Spec format:
  {
    "resources": [
      { "name": "users", "idField": "id", "seed": [{ "id": 1, "name": "Ada" }] }
    ]
  }

  Every resource gets full CRUD at /<name> and /<name>/:<id>, plus /_health
  and /_spec. List endpoints accept ?q=, ?sort=, ?page= and ?limit=.

Examples:
  apiforge serve spec.json --port 4400 --cors
  apiforge serve spec.json --persist state.json --delay 150
  apiforge check spec.json
  apiforge seed spec.json --resource users --count 100 --seed 7 > seeded.json
`;

function packageVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

async function serveCommand(argv: string[]): Promise<number> {
  const parsed = parseArgv(argv, {
    values: ["port", "delay", "persist"],
    booleans: ["cors", "reset", "watch"],
  });
  const specPath = parsed.command;
  if (specPath === undefined || parsed.positionals.length > 0) {
    throw new UsageError("serve needs exactly one spec file: apiforge serve spec.json");
  }
  const port = intFlag(parsed, "port", { min: 0, max: 65535, fallback: 4400 })!;
  const delayMs = intFlag(parsed, "delay", { min: 0, max: 60_000, fallback: 0 })!;
  const persistPath = flagValue(parsed, "persist");
  const reset = flagBool(parsed, "reset");
  const cors = flagBool(parsed, "cors");
  const watch = flagBool(parsed, "watch");

  const spec = readSpecFile(specPath);
  const store = new Store(spec);

  if (persistPath !== undefined) {
    if (reset) {
      persistStore(persistPath, store);
    } else {
      const saved = loadPersistedState(persistPath);
      if (saved !== undefined) {
        store.restore(saved);
        console.log(`apiforge restored state from ${persistPath}`);
      }
    }
  }

  const running = await startMockServer({ spec, store, cors, delayMs, persistPath, port });
  console.log(`apiforge serving ${spec.resources.length} resource(s) on ${running.url}`);
  for (const name of store.resourceNames()) {
    const resource = store.getResource(name)!;
    console.log(`  /${name} (${store.count(name)} records, idField: ${resource.idField})`);
  }
  console.log("press Ctrl+C to stop");

  const stopWatching = watch
    ? watchSpec(
        specPath,
        (next) => {
          const result = running.reload(next);
          console.log(
            `apiforge reloaded ${specPath}: ${result.kept.length} kept, ${result.added.length} added, ${result.removed.length} removed`,
          );
        },
        (message) => {
          console.error(`apiforge: spec reload failed, still serving the old spec: ${message}`);
        },
      )
    : (): void => {};
  if (watch) console.log(`watching ${specPath} for changes`);

  await new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  stopWatching();
  await running.close();
  return 0;
}

function checkCommand(argv: string[]): number {
  const parsed = parseArgv(argv);
  const specPath = parsed.command;
  if (specPath === undefined || parsed.positionals.length > 0) {
    throw new UsageError("check needs exactly one spec file: apiforge check spec.json");
  }
  const spec = readSpecFile(specPath);
  const records = spec.resources.reduce((sum, resource) => sum + resource.seed.length, 0);
  console.log(`ok: ${spec.resources.length} resource(s), ${records} seed record(s)`);
  return 0;
}

function seedCommand(argv: string[]): number {
  const parsed = parseArgv(argv, { values: ["resource", "count", "seed"] });
  const specPath = parsed.command;
  if (specPath === undefined || parsed.positionals.length > 0) {
    throw new UsageError("seed needs exactly one spec file: apiforge seed spec.json --resource users");
  }
  const resourceName = flagValue(parsed, "resource");
  if (resourceName === undefined) {
    throw new UsageError("seed needs --resource <name> (see the spec file for resource names)");
  }
  const count = intFlag(parsed, "count", { min: 1, max: 10_000, fallback: 10 })!;
  const seed = intFlag(parsed, "seed", { min: 0, max: 4_294_967_295 }) ?? Math.floor(Math.random() * 4_294_967_296);

  const spec = readSpecFile(specPath);
  const index = spec.resources.findIndex((resource) => resource.name === resourceName);
  if (index === -1) {
    const available = spec.resources.map((resource) => resource.name).join(", ");
    throw new AppError(`resource "${resourceName}" not found in "${specPath}" (available: ${available})`);
  }
  const resource = spec.resources[index]!;
  const seeded = { ...resource, seed: generateSeed(resource, count, seed) };
  const output = {
    resources: spec.resources.map((candidate, position) => (position === index ? seeded : candidate)),
  };
  console.log(JSON.stringify(output, null, 2));
  return 0;
}

async function main(argv: string[]): Promise<number> {
  if (argv.some((arg) => arg === "--help" || arg === "-h")) {
    console.log(HELP);
    return 0;
  }
  if (argv.some((arg) => arg === "--version" || arg === "-v")) {
    console.log(`apiforge ${packageVersion()}`);
    return 0;
  }

  const [command, ...rest] = argv;
  if (command === undefined) {
    console.error(HELP);
    return 2;
  }
  switch (command) {
    case "serve":
      return serveCommand(rest);
    case "check":
      return checkCommand(rest);
    case "seed":
      return seedCommand(rest);
    default:
      throw new UsageError(`unknown command "${command}" - try serve, check or seed`);
  }
}

async function run(argv: string[]): Promise<number> {
  try {
    return await main(argv);
  } catch (error) {
    if (error instanceof AppError) {
      console.error(`apiforge: ${error.message}`);
      return error.exitCode;
    }
    console.error(`apiforge: ${(error as Error).message}`);
    return 1;
  }
}

process.exitCode = await run(process.argv.slice(2));
