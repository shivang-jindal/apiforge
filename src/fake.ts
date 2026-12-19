import type { ResourceSpec } from "./spec.ts";

/**
 * Deterministic fake-data generator. Word lists are fixed so the same seed
 * always produces the same records on every machine.
 */

const FIRST_NAMES = [
  "Ada", "Grace", "Linus", "Margaret", "Dennis", "Barbara", "Ken", "Radia",
  "Guido", "Anita", "Alan", "Frances", "John", "Katherine", "Tim", "Sophie",
  "Edsger", "Hedy", "Bjarne", "Shafi",
];
const LAST_NAMES = [
  "Lovelace", "Hopper", "Torvalds", "Hamilton", "Ritchie", "Liskov", "Thompson",
  "Perlman", "Rossum", "Borg", "Turing", "Allen", "McCarthy", "Johnson",
  "Berners-Lee", "Wilson", "Dijkstra", "Lamarr", "Stroustrup", "Goldwasser",
];
const CITIES = [
  "Mumbai", "Berlin", "Austin", "Tokyo", "Lisbon", "Toronto", "Nairobi",
  "Seoul", "Paris", "Denver", "Sydney", "Warsaw", "Bengaluru", "Oslo", "Lima",
];
const COUNTRIES = [
  "India", "Germany", "United States", "Japan", "Portugal", "Canada", "Kenya",
  "South Korea", "France", "Brazil", "Australia", "Poland", "Norway", "Peru",
];
const COMPANIES = [
  "Acme Labs", "Globex", "Initech", "Umbrella Works", "Hooli", "Stark Supply",
  "Wayne Tools", "Wonka Systems", "Tyrell Data", "Cyberdyne",
];
const TAGS = ["alpha", "beta", "stable", "legacy", "internal", "public", "draft", "verified"];
const VERBS = ["ships", "parses", "tracks", "caches", "routes", "queues", "renders", "probes"];
const NOUNS = ["gateway", "ledger", "parser", "queue", "cache", "router", "engine", "worker"];
const ADJECTIVES = ["Fast", "Tiny", "Robust", "Modular", "Portable", "Quiet", "Sharp", "Solid"];
const ROLES = ["admin", "editor", "viewer", "owner"];
const STATUSES = ["active", "pending", "archived", "disabled"];

/** Small fast PRNG (mulberry32) so output is reproducible from one integer. */
function mulberry32(initial: number): () => number {
  let state = initial | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface FakeContext {
  random: () => number;
  index: number;
}

function pick<T>(context: FakeContext, values: readonly T[]): T {
  return values[Math.floor(context.random() * values.length)]!;
}

function intBetween(context: FakeContext, min: number, max: number): number {
  return min + Math.floor(context.random() * (max - min + 1));
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function isoDate(context: FakeContext): string {
  const start = Date.UTC(2020, 0, 1);
  const spanDays = 6 * 365;
  const day = intBetween(context, 0, spanDays);
  const ms = start + day * 86_400_000 + intBetween(context, 0, 86_399) * 1000;
  return new Date(ms).toISOString();
}

function sentence(context: FakeContext): string {
  return `${pick(context, ADJECTIVES)} ${pick(context, NOUNS)} ${pick(context, VERBS)} the ${pick(context, NOUNS)}`;
}

/** Generate one value for a field based on its name (camelCase-insensitive). */
export function fakeValue(key: string, context: FakeContext, idField: string): unknown {
  if (key === idField) return context.index;
  const lower = key.toLowerCase();
  const first = pick(context, FIRST_NAMES);
  const last = pick(context, LAST_NAMES);

  if (lower === "firstname" || lower === "givenname") return first;
  if (lower === "lastname" || lower === "surname" || lower === "familyname") return last;
  if (lower === "name" || lower === "fullname" || lower === "displayname") return `${first} ${last}`;
  if (lower === "username" || lower === "handle" || lower === "slug") {
    return `${slug(first)}_${slug(last)}${context.index}`;
  }
  if (lower === "email" || lower === "mail") {
    return `${slug(first)}.${slug(last)}${context.index}@example.com`;
  }
  if (lower === "age") return intBetween(context, 18, 80);
  if (lower === "city" || lower === "town") return pick(context, CITIES);
  if (lower === "country") return pick(context, COUNTRIES);
  if (lower === "company" || lower === "organization" || lower === "org") return pick(context, COMPANIES);
  if (lower === "title" || lower === "headline" || lower === "subject") {
    return `${pick(context, ADJECTIVES)} ${pick(context, NOUNS)}`;
  }
  if (lower === "body" || lower === "content" || lower === "description" || lower === "bio" || lower === "text") {
    return sentence(context);
  }
  if (lower === "price" || lower === "amount" || lower === "cost") {
    return Math.round(context.random() * 100_000) / 100;
  }
  if (lower === "count" || lower === "quantity" || lower === "stock" || lower === "views") {
    return intBetween(context, 0, 500);
  }
  if (lower === "rating" || lower === "score") {
    return Math.round(context.random() * 50) / 10;
  }
  if (lower === "active" || lower === "enabled" || lower === "published" || lower === "verified") {
    return context.random() > 0.35;
  }
  if (lower === "role") return pick(context, ROLES);
  if (lower === "status") return pick(context, STATUSES);
  if (lower === "tags" || lower === "labels") {
    const many = intBetween(context, 1, 3);
    const tags: string[] = [];
    for (let i = 0; i < many; i++) tags.push(pick(context, TAGS));
    return [...new Set(tags)];
  }
  if (lower === "url" || lower === "website" || lower === "link") {
    return `https://example.com/${slug(pick(context, NOUNS))}/${context.index}`;
  }
  if (lower === "phone" || lower === "phonenumber") {
    return `+1-555-${String(intBetween(context, 100, 999))}-${String(context.index).padStart(4, "0")}`;
  }
  if (lower.endsWith("at") || lower.endsWith("date") || lower === "birthday" || lower === "timestamp") {
    return isoDate(context);
  }
  return `${pick(context, ADJECTIVES)} ${pick(context, NOUNS)}`;
}

/** Generate `count` records for a resource, using its existing seed keys as a template. */
export function generateSeed(
  resource: ResourceSpec,
  count: number,
  seed: number,
): Record<string, unknown>[] {
  const random = mulberry32(seed);
  const template = resource.seed[0];
  const fields =
    template === undefined
      ? []
      : Object.keys(template).filter((key) => key !== resource.idField);
  const keys = fields.length > 0 ? fields : ["name", "email", "createdAt"];

  const records: Record<string, unknown>[] = [];
  for (let index = 1; index <= count; index++) {
    const context: FakeContext = { random, index };
    const record: Record<string, unknown> = {};
    record[resource.idField] = index;
    for (const key of keys) {
      record[key] = fakeValue(key, context, resource.idField);
    }
    records.push(record);
  }
  return records;
}
