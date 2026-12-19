import assert from "node:assert/strict";
import test from "node:test";
import type { ApiSpec } from "../src/spec.ts";
import { ConflictError, Store } from "../src/store.ts";

function makeSpec(): ApiSpec {
  return {
    resources: [
      {
        name: "users",
        idField: "id",
        seed: [
          { id: 1, name: "Ada Lovelace", city: "London", age: 36 },
          { id: 2, name: "Grace Hopper", city: "New York", age: 85 },
          { id: 3, name: "Linus Torvalds", city: "Helsinki", age: 54 },
        ],
      },
      { name: "posts", idField: "slug", seed: [{ slug: "hello", title: "Hello" }] },
    ],
  };
}

const defaultQuery = { page: 1, limit: 20 };

test("list returns every record with pagination metadata", () => {
  const store = new Store(makeSpec());
  const result = store.list("users", defaultQuery);
  assert.equal(result.items.length, 3);
  assert.deepEqual(result.meta, { page: 1, limit: 20, total: 3, totalPages: 1 });
});

test("list filters q case-insensitively across scalar fields", () => {
  const store = new Store(makeSpec());
  assert.deepEqual(
    store.list("users", { ...defaultQuery, q: "GRACE" }).items.map((item) => item.id),
    [2],
  );
  assert.deepEqual(
    store.list("users", { ...defaultQuery, q: "york" }).items.map((item) => item.id),
    [2],
  );
  assert.equal(store.list("users", { ...defaultQuery, q: "zebra" }).items.length, 0);
});

test("list sorts ascending and descending with -field", () => {
  const store = new Store(makeSpec());
  assert.deepEqual(
    store.list("users", { ...defaultQuery, sort: "age" }).items.map((item) => item.age),
    [36, 54, 85],
  );
  assert.deepEqual(
    store.list("users", { ...defaultQuery, sort: "-age" }).items.map((item) => item.age),
    [85, 54, 36],
  );
});

test("list sorts missing values last in both directions", () => {
  const store = new Store(makeSpec());
  store.create("users", { id: 4, name: "No City" });
  const ascending = store.list("users", { ...defaultQuery, sort: "city" }).items;
  const descending = store.list("users", { ...defaultQuery, sort: "-city" }).items;
  assert.equal(ascending.at(-1)!.id, 4);
  assert.equal(descending.at(-1)!.id, 4);
});

test("list paginates with page and limit", () => {
  const store = new Store(makeSpec());
  const second = store.list("users", { page: 2, limit: 2 });
  assert.equal(second.items.length, 1);
  assert.deepEqual(second.meta, { page: 2, limit: 2, total: 3, totalPages: 2 });
  const beyond = store.list("users", { page: 9, limit: 2 });
  assert.equal(beyond.items.length, 0);
  assert.equal(beyond.meta.total, 3);
});

test("create assigns max numeric id + 1", () => {
  const store = new Store(makeSpec());
  assert.equal(store.create("users", { name: "New" }).id, 4);
  assert.equal(store.create("users", { name: "Another" }).id, 5);
});

test("create with string ids generates a uuid", () => {
  const store = new Store(makeSpec());
  const created = store.create("posts", { title: "Third" });
  assert.match(String(created.slug), /^[0-9a-f-]{36}$/);
});

test("create rejects a duplicate id", () => {
  const store = new Store(makeSpec());
  assert.throws(() => store.create("users", { id: 1 }), ConflictError);
});

test("find matches numeric ids given as path strings", () => {
  const store = new Store(makeSpec());
  assert.equal(store.find("users", "2")!.name, "Grace Hopper");
  assert.equal(store.find("users", "99"), undefined);
});

test("replace swaps the record and keeps the path id and its type", () => {
  const store = new Store(makeSpec());
  const replaced = store.replace("users", "2", { id: 999, name: "Grace Q." })!;
  assert.equal(replaced.id, 2);
  assert.equal(replaced.name, "Grace Q.");
  assert.equal(store.find("users", "2")!.name, "Grace Q.");
  assert.equal(store.find("users", "999"), undefined);
});

test("patch merges fields and never changes the id", () => {
  const store = new Store(makeSpec());
  const patched = store.patch("users", "1", { id: 42, city: "Paris" })!;
  assert.equal(patched.id, 1);
  assert.equal(patched.city, "Paris");
  assert.equal(patched.name, "Ada Lovelace");
});

test("remove deletes a record and reports whether it existed", () => {
  const store = new Store(makeSpec());
  assert.equal(store.remove("users", "1"), true);
  assert.equal(store.find("users", "1"), undefined);
  assert.equal(store.remove("users", "1"), false);
});

test("snapshot and restore round-trip the data", () => {
  const store = new Store(makeSpec());
  store.remove("users", "1");
  store.create("users", { name: "Kept" });
  const snapshot = store.snapshot(new Date("2025-01-01T00:00:00.000Z"));
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.savedAt, "2025-01-01T00:00:00.000Z");

  const other = new Store(makeSpec());
  other.restore(snapshot);
  assert.equal(other.count("users"), 3);
  assert.equal(other.find("users", "1"), undefined);
});

test("reseed restores the spec seeds", () => {
  const store = new Store(makeSpec());
  store.remove("users", "1");
  store.create("users", { name: "Temp" });
  store.reseed();
  assert.equal(store.count("users"), 3);
  assert.equal(store.find("users", "1")!.name, "Ada Lovelace");
});

test("restore rejects persisted records without a usable id", () => {
  const store = new Store(makeSpec());
  const savedAt = new Date(0).toISOString();
  assert.throws(
    () => store.restore({ version: 1, savedAt, resources: { users: [{ name: "No id" }] } }),
    /persisted users\[0\] has no usable "id"/,
  );
  assert.throws(
    () => store.restore({ version: 1, savedAt, resources: { users: [{ id: 1 }, { id: 1 }] } }),
    /persisted users\[1\] repeats id "1"/,
  );
});
