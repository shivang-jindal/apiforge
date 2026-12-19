import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readSpecFile, validateSpec } from "../src/spec.ts";
import { fixture } from "./helpers.ts";

test("valid spec produces no validation errors", () => {
  const errors = validateSpec({
    resources: [{ name: "users", seed: [{ id: 1, name: "Ada" }] }],
  });
  assert.deepEqual(errors, []);
});

test("readSpecFile applies defaults: idField=id, seed=[]", () => {
  const spec = readSpecFile(fixture("users-spec.json"));
  assert.equal(spec.resources.length, 2);
  const posts = spec.resources.find((resource) => resource.name === "posts")!;
  assert.equal(posts.idField, "id");
  assert.equal(posts.seed.length, 2);
  const users = spec.resources.find((resource) => resource.name === "users")!;
  assert.equal(users.seed.length, 3);
});

test("rejects a non-object root", () => {
  assert.deepEqual(validateSpec([]), ["spec: expected a JSON object at the top level"]);
  assert.deepEqual(validateSpec("nope"), ["spec: expected a JSON object at the top level"]);
});

test("rejects unknown top-level keys", () => {
  const errors = validateSpec({ resources: [{ name: "users" }], database: {} });
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /spec\.database: unknown key/);
});

test("rejects missing, non-array and empty resources", () => {
  assert.match(validateSpec({})[0]!, /spec\.resources: required/);
  assert.match(validateSpec({ resources: "users" })[0]!, /must be an array/);
  assert.match(validateSpec({ resources: [] })[0]!, /at least one resource/);
});

test("rejects duplicate resource names case-insensitively", () => {
  const errors = validateSpec({
    resources: [{ name: "users" }, { name: "Users" }],
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /resources\[1\]\.name: duplicate resource name "Users"/);
});

test("rejects unknown keys inside a resource", () => {
  const errors = validateSpec({ resources: [{ name: "users", fields: [] }] });
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /resources\[0\]\.fields: unknown key/);
});

test("rejects names that are not URL-safe", () => {
  for (const name of ["", "bad name", "_health", "users/v2", "café"]) {
    const errors = validateSpec({ resources: [{ name }] });
    assert.ok(errors.length > 0, `expected "${name}" to be rejected`);
  }
});

test("rejects a non-string idField", () => {
  const errors = validateSpec({ resources: [{ name: "users", idField: 42 }] });
  assert.match(errors[0]!, /resources\[0\]\.idField: must be a non-empty string/);
});

test("rejects seed records missing the idField", () => {
  const errors = validateSpec({
    resources: [{ name: "users", idField: "userId", seed: [{ id: 1 }] }],
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /resources\[0\]\.seed\[0\]\.userId: missing idField "userId"/);
});

test("rejects duplicate and non-scalar ids", () => {
  const errors = validateSpec({
    resources: [
      {
        name: "users",
        seed: [{ id: 1 }, { id: 1 }, { id: { nested: true } }, { id: null }],
      },
    ],
  });
  assert.equal(errors.length, 3);
  assert.match(errors[0]!, /seed\[1\]\.id: duplicate id "1"/);
  assert.match(errors[1]!, /seed\[2\]\.id: must be a string or number/);
  assert.match(errors[2]!, /seed\[3\]\.id: must be a string or number/);
});

test("readSpecFile reports missing files clearly", () => {
  assert.throws(
    () => readSpecFile(fixture("does-not-exist.json")),
    /cannot read spec file ".*does-not-exist\.json": file not found/,
  );
});

test("readSpecFile reports invalid JSON with the file path", () => {
  const directory = mkdtempSync(join(tmpdir(), "apiforge-spec-"));
  try {
    const path = join(directory, "broken.json");
    writeFileSync(path, "{ not json");
    assert.throws(() => readSpecFile(path), /is not valid JSON/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("readSpecFile aggregates every validation error from a bad spec", () => {
  try {
    readSpecFile(fixture("invalid-spec.json"));
    assert.fail("expected readSpecFile to throw");
  } catch (error) {
    const message = (error as Error).message;
    assert.match(message, /invalid:/);
    assert.match(message, /resources\[0\]\.seed\[0\]\.id: missing idField "id"/);
    assert.match(message, /resources\[1\]\.name: duplicate resource name "users"/);
    assert.match(message, /resources\[1\]\.extra: unknown key/);
    assert.match(message, /resources\[1\]\.seed\[1\]\.id: duplicate id "1"/);
  }
});
