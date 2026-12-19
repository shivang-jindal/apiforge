import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { AppError } from "./errors.ts";
import { isPlainObject } from "./spec.ts";
import type { PersistedState, Store } from "./store.ts";

/**
 * Read a persisted state file. A missing file is fine (first run); a corrupt
 * file is an error and is never overwritten implicitly.
 */
export function loadPersistedState(path: string): PersistedState | undefined {
  if (!existsSync(path)) return undefined;

  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new AppError(`cannot read persist file "${path}": ${(error as Error).message}`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new AppError(
      `persist file "${path}" is not valid JSON (${(error as Error).message}) - fix or delete it, or run with --reset`,
    );
  }

  return parsePersistedState(raw, path);
}

export function parsePersistedState(raw: unknown, path = "persist file"): PersistedState {
  if (!isPlainObject(raw)) {
    throw new AppError(`persist file "${path}" is corrupt: expected a JSON object`);
  }
  if (raw.version !== 1) {
    throw new AppError(
      `persist file "${path}" is corrupt: unsupported version ${JSON.stringify(raw.version)} (expected 1)`,
    );
  }
  if (!isPlainObject(raw.resources)) {
    throw new AppError(`persist file "${path}" is corrupt: "resources" must be an object`);
  }
  const resources: Record<string, Record<string, unknown>[]> = {};
  for (const [name, items] of Object.entries(raw.resources)) {
    if (!Array.isArray(items) || !items.every((item) => isPlainObject(item))) {
      throw new AppError(
        `persist file "${path}" is corrupt: resources.${name} must be an array of objects`,
      );
    }
    resources[name] = items;
  }
  return {
    version: 1,
    savedAt: typeof raw.savedAt === "string" ? raw.savedAt : new Date(0).toISOString(),
    resources,
  };
}

/** Atomic write: temp file in the same directory, then rename over the target. */
export function savePersistedState(path: string, state: PersistedState): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

/** Save the store's current contents to disk. */
export function persistStore(path: string, store: Store, now: Date = new Date()): void {
  savePersistedState(path, store.snapshot(now));
}
