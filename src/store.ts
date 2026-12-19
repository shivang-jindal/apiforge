import { randomUUID } from "node:crypto";
import type { ApiSpec, ResourceSpec } from "./spec.ts";

export interface ListQuery {
  q?: string;
  sort?: string;
  page: number;
  limit: number;
  /** Exact-match field filters; several values for one field are OR. */
  filters?: Record<string, string[]>;
}

export interface PageMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ListResult {
  items: Record<string, unknown>[];
  meta: PageMeta;
}

export interface PersistedState {
  version: 1;
  savedAt: string;
  resources: Record<string, Record<string, unknown>[]>;
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/** A record field with the wrong type - maps to a 400, not a 409. */
export class InvalidFieldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidFieldError";
  }
}

interface ResourceState {
  spec: ResourceSpec;
  items: Record<string, unknown>[];
}

function idOf(item: Record<string, unknown>, idField: string): unknown {
  return item[idField];
}

function scalarText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function compareValues(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const left = String(a);
  const right = String(b);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

/**
 * In-memory data store for every resource in the spec. All mutations return
 * clones, so callers can never mutate state behind the store's back.
 */
export class Store {
  private readonly resources = new Map<string, ResourceState>();

  constructor(spec: ApiSpec) {
    for (const resource of spec.resources) {
      this.resources.set(resource.name, { spec: resource, items: clone(resource.seed) });
    }
  }

  resourceNames(): string[] {
    return [...this.resources.keys()];
  }

  getResource(name: string): ResourceSpec | undefined {
    return this.resources.get(name)?.spec;
  }

  count(name: string): number {
    return this.resources.get(name)?.items.length ?? 0;
  }

  totalRecords(): number {
    let total = 0;
    for (const state of this.resources.values()) total += state.items.length;
    return total;
  }

  list(name: string, query: ListQuery): ListResult {
    const state = this.mustGet(name);
    let items = state.items;

    if (query.q !== undefined && query.q !== "") {
      const needle = query.q.toLowerCase();
      items = items.filter((item) =>
        Object.values(item).some((value) => scalarText(value).toLowerCase().includes(needle)),
      );
    }

    for (const [field, values] of Object.entries(query.filters ?? {})) {
      items = items.filter((item) => values.includes(scalarText(item[field])));
    }

    if (query.sort !== undefined && query.sort !== "") {
      const descending = query.sort.startsWith("-");
      const field = descending ? query.sort.slice(1) : query.sort;
      items = [...items].sort((a, b) => {
        const aValue = a[field];
        const bValue = b[field];
        const aMissing = aValue === undefined || aValue === null;
        const bMissing = bValue === undefined || bValue === null;
        if (aMissing || bMissing) {
          if (aMissing && bMissing) return 0;
          return aMissing ? 1 : -1;
        }
        const comparison = compareValues(aValue, bValue);
        return descending ? -comparison : comparison;
      });
    }

    const total = items.length;
    const start = (query.page - 1) * query.limit;
    const pageItems = items.slice(start, start + query.limit);
    return {
      items: clone(pageItems),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  }

  find(name: string, id: string): Record<string, unknown> | undefined {
    const state = this.mustGet(name);
    const item = state.items.find((candidate) => String(idOf(candidate, state.spec.idField)) === id);
    return item === undefined ? undefined : clone(item);
  }

  create(name: string, body: Record<string, unknown>): Record<string, unknown> {
    const state = this.mustGet(name);
    const idField = state.spec.idField;
    const item = clone(body);
    const provided = item[idField];
    if (provided === undefined || provided === null || provided === "") {
      item[idField] = this.nextId(state);
    } else {
      if (typeof provided !== "string" && typeof provided !== "number") {
        throw new InvalidFieldError(`"${idField}" must be a string or number`);
      }
      if (state.items.some((existing) => String(idOf(existing, idField)) === String(provided))) {
        throw new ConflictError(`${name} with ${idField} "${String(provided)}" already exists`);
      }
    }
    state.items.push(item);
    return clone(item);
  }

  replace(name: string, id: string, body: Record<string, unknown>): Record<string, unknown> | undefined {
    const state = this.mustGet(name);
    const index = this.indexOf(state, id);
    if (index === -1) return undefined;
    const existing = state.items[index]!;
    const idField = state.spec.idField;
    const item = clone(body);
    item[idField] = coerceLike(existing[idField], id);
    state.items[index] = item;
    return clone(item);
  }

  patch(name: string, id: string, body: Record<string, unknown>): Record<string, unknown> | undefined {
    const state = this.mustGet(name);
    const index = this.indexOf(state, id);
    if (index === -1) return undefined;
    const idField = state.spec.idField;
    const existing = state.items[index]!;
    const merged = { ...existing, ...clone(body), [idField]: existing[idField] };
    state.items[index] = merged;
    return clone(merged);
  }

  remove(name: string, id: string): boolean {
    const state = this.mustGet(name);
    const index = this.indexOf(state, id);
    if (index === -1) return false;
    state.items.splice(index, 1);
    return true;
  }

  snapshot(now: Date = new Date()): PersistedState {
    const resources: Record<string, Record<string, unknown>[]> = {};
    for (const [name, state] of this.resources) {
      resources[name] = clone(state.items);
    }
    return { version: 1, savedAt: now.toISOString(), resources };
  }

  /** Replace item lists from a saved snapshot. Unknown resources are ignored. */
  restore(state: PersistedState): void {
    for (const [name, items] of Object.entries(state.resources)) {
      const resource = this.resources.get(name);
      if (resource === undefined) continue;
      const idField = resource.spec.idField;
      const seen = new Set<string>();
      items.forEach((item, index) => {
        const id = item[idField];
        if (typeof id !== "string" && typeof id !== "number") {
          throw new Error(
            `persisted ${name}[${index}] has no usable "${idField}" - fix or delete the persist file, or run with --reset`,
          );
        }
        const key = String(id);
        if (seen.has(key)) {
          throw new Error(
            `persisted ${name}[${index}] repeats ${idField} "${key}" - fix or delete the persist file, or run with --reset`,
          );
        }
        seen.add(key);
      });
      resource.items = clone(items);
    }
  }

  /** Rebuild all resources from the spec seeds. */
  reseed(): void {
    for (const state of this.resources.values()) {
      state.items = clone(state.spec.seed);
    }
  }

  private mustGet(name: string): ResourceState {
    const state = this.resources.get(name);
    if (state === undefined) throw new Error(`unknown resource "${name}"`);
    return state;
  }

  private indexOf(state: ResourceState, id: string): number {
    return state.items.findIndex((item) => String(idOf(item, state.spec.idField)) === id);
  }

  private nextId(state: ResourceState): number | string {
    const idField = state.spec.idField;
    const ids = state.items.map((item) => idOf(item, idField));
    if (ids.some((id) => typeof id === "string")) return randomUUID();
    const numbers = ids.filter((id): id is number => typeof id === "number");
    return numbers.length === 0 ? 1 : Math.max(...numbers) + 1;
  }
}

/** Keep the path id's original type (numeric seeds get numeric ids back). */
function coerceLike(original: unknown, id: string): unknown {
  if (typeof original === "number" && /^-?\d+(\.\d+)?$/.test(id)) return Number(id);
  return id;
}
