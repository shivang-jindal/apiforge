import { readFileSync } from "node:fs";
import { AppError } from "./errors.ts";

export const DEFAULT_ID_FIELD = "id";

export interface ResourceSpec {
  name: string;
  idField: string;
  seed: Record<string, unknown>[];
}

export interface ApiSpec {
  resources: ResourceSpec[];
}

const ROOT_KEYS = ["resources"];
const RESOURCE_KEYS = ["name", "seed", "idField"];
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKeys(object: Record<string, unknown>, allowed: string[]): string[] {
  return Object.keys(object)
    .filter((key) => !allowed.includes(key))
    .sort();
}

/**
 * Validate a parsed spec document. Returns every problem found (with a JSON
 * path) so `apiforge check` can report them all at once instead of one by one.
 */
export function validateSpec(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return ["spec: expected a JSON object at the top level"];
  }

  for (const key of unknownKeys(raw, ROOT_KEYS)) {
    errors.push(`spec.${key}: unknown key (allowed: ${ROOT_KEYS.join(", ")})`);
  }

  const resources = raw.resources;
  if (resources === undefined) {
    errors.push("spec.resources: required - an array of resources");
    return errors;
  }
  if (!Array.isArray(resources)) {
    errors.push("spec.resources: must be an array of resources");
    return errors;
  }
  if (resources.length === 0) {
    errors.push("spec.resources: must contain at least one resource");
    return errors;
  }

  const seenNames = new Map<string, number>();
  resources.forEach((resource, index) => {
    const path = `resources[${index}]`;
    if (!isPlainObject(resource)) {
      errors.push(`${path}: must be an object with a "name"`);
      return;
    }
    for (const key of unknownKeys(resource, RESOURCE_KEYS)) {
      errors.push(`${path}.${key}: unknown key (allowed: ${RESOURCE_KEYS.join(", ")})`);
    }

    let name: string | undefined;
    if (resource.name === undefined) {
      errors.push(`${path}.name: required - a URL-safe resource name`);
    } else if (typeof resource.name !== "string" || resource.name.trim() === "") {
      errors.push(`${path}.name: must be a non-empty string`);
    } else if (!NAME_PATTERN.test(resource.name)) {
      errors.push(
        `${path}.name: "${resource.name}" is not URL-safe - use letters, digits, "-" and "_" only`,
      );
    } else {
      name = resource.name;
      const previous = seenNames.get(name.toLowerCase());
      if (previous !== undefined) {
        errors.push(
          `${path}.name: duplicate resource name "${name}" (already used by resources[${previous}])`,
        );
      } else {
        seenNames.set(name.toLowerCase(), index);
      }
    }

    let idField = DEFAULT_ID_FIELD;
    if (resource.idField !== undefined) {
      if (typeof resource.idField !== "string" || resource.idField.trim() === "") {
        errors.push(`${path}.idField: must be a non-empty string`);
        return;
      }
      idField = resource.idField;
    }

    if (resource.seed !== undefined && !Array.isArray(resource.seed)) {
      errors.push(`${path}.seed: must be an array of objects`);
      return;
    }
    const seed = (resource.seed as unknown[] | undefined) ?? [];
    const seenIds = new Map<string, number>();
    seed.forEach((record, seedIndex) => {
      const seedPath = `${path}.seed[${seedIndex}]`;
      if (!isPlainObject(record)) {
        errors.push(`${seedPath}: must be an object`);
        return;
      }
      if (!(idField in record)) {
        errors.push(`${seedPath}.${idField}: missing idField "${idField}"`);
        return;
      }
      const id = record[idField];
      if (
        id === null ||
        id === undefined ||
        (typeof id !== "string" && typeof id !== "number") ||
        (typeof id === "number" && !Number.isFinite(id))
      ) {
        errors.push(`${seedPath}.${idField}: must be a string or number`);
        return;
      }
      const key = String(id);
      const previous = seenIds.get(key);
      if (previous !== undefined) {
        errors.push(`${seedPath}.${idField}: duplicate id "${key}" (already used by seed[${previous}])`);
      } else {
        seenIds.set(key, seedIndex);
      }
    });
  });

  return errors;
}

/** Turn a validated spec into the normalized runtime shape (defaults applied). */
export function normalizeSpec(raw: unknown): ApiSpec {
  const document = raw as { resources: Record<string, unknown>[] };
  return {
    resources: document.resources.map((resource) => ({
      name: resource.name as string,
      idField: (resource.idField as string | undefined) ?? DEFAULT_ID_FIELD,
      seed: structuredClone((resource.seed as Record<string, unknown>[] | undefined) ?? []),
    })),
  };
}

/** Read a spec file from disk, reporting JSON and validation problems clearly. */
export function readSpecFile(path: string): ApiSpec {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason = code === "ENOENT" ? "file not found" : ((error as Error).message);
    throw new AppError(`cannot read spec file "${path}": ${reason}`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new AppError(`spec file "${path}" is not valid JSON: ${(error as Error).message}`);
  }

  const errors = validateSpec(raw);
  if (errors.length > 0) {
    const detail = errors.map((error) => `  - ${error}`).join("\n");
    throw new AppError(`spec file "${path}" is invalid:\n${detail}`);
  }
  return normalizeSpec(raw);
}
