import assert from "node:assert/strict";
import test from "node:test";
import { generateSeed } from "../src/fake.ts";
import type { ResourceSpec } from "../src/spec.ts";

const template: ResourceSpec = {
  name: "users",
  idField: "id",
  seed: [
    {
      id: 1,
      name: "Ada Lovelace",
      email: "ada@example.com",
      active: true,
      createdAt: "2024-01-01T00:00:00.000Z",
    },
  ],
};

test("same seed and count produce identical records", () => {
  const first = generateSeed(template, 20, 42);
  const second = generateSeed(template, 20, 42);
  assert.deepEqual(first, second);
});

test("different seeds produce different records", () => {
  const first = generateSeed(template, 20, 1);
  const second = generateSeed(template, 20, 2);
  assert.notDeepEqual(first, second);
});

test("generates exactly count records with sequential ids", () => {
  const records = generateSeed(template, 5, 7);
  assert.equal(records.length, 5);
  assert.deepEqual(
    records.map((record) => record.id),
    [1, 2, 3, 4, 5],
  );
});

test("uses the existing seed keys as a template", () => {
  const [record] = generateSeed(template, 1, 3);
  assert.deepEqual(Object.keys(record!).sort(), ["active", "createdAt", "email", "id", "name"]);
  assert.equal(typeof record!.active, "boolean");
  assert.match(String(record!.email), /^[a-z.0-9]+@example\.com$/);
  assert.ok(!Number.isNaN(Date.parse(String(record!.createdAt))));
});

test("falls back to name, email and createdAt without a template", () => {
  const [record] = generateSeed({ name: "things", idField: "id", seed: [] }, 1, 9);
  assert.deepEqual(Object.keys(record!).sort(), ["createdAt", "email", "id", "name"]);
});

test("respects a custom idField", () => {
  const resource: ResourceSpec = {
    name: "users",
    idField: "userId",
    seed: [{ userId: 1, name: "Ada Lovelace", email: "ada@example.com" }],
  };
  const records = generateSeed(resource, 3, 5);
  assert.deepEqual(
    records.map((record) => record.userId),
    [1, 2, 3],
  );
  assert.ok(records.every((record) => !("id" in record)));
});
