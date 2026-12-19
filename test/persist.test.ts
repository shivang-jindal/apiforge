import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  loadPersistedState,
  parsePersistedState,
  persistStore,
  savePersistedState,
} from "../src/persist.ts";
import type { ApiSpec } from "../src/spec.ts";
import { Store } from "../src/store.ts";

function withTempDir(run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "apiforge-persist-"));
  try {
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function makeStore(): Store {
  const spec: ApiSpec = {
    resources: [{ name: "users", idField: "id", seed: [{ id: 1, name: "Ada" }] }],
  };
  return new Store(spec);
}

test("loading a missing file returns undefined", () => {
  withTempDir((directory) => {
    assert.equal(loadPersistedState(join(directory, "state.json")), undefined);
  });
});

test("save then load round-trips through disk", () => {
  withTempDir((directory) => {
    const path = join(directory, "nested", "state.json");
    const store = makeStore();
    store.create("users", { name: "Grace" });
    persistStore(path, store, new Date("2025-05-05T00:00:00.000Z"));

    const loaded = loadPersistedState(path)!;
    assert.equal(loaded.version, 1);
    assert.equal(loaded.savedAt, "2025-05-05T00:00:00.000Z");
    assert.equal(loaded.resources.users!.length, 2);

    const restored = makeStore();
    restored.restore(loaded);
    assert.equal(restored.find("users", "2")!.name, "Grace");
  });
});

test("a corrupt JSON file is reported and left untouched", () => {
  withTempDir((directory) => {
    const path = join(directory, "state.json");
    writeFileSync(path, "{ definitely not json");
    assert.throws(() => loadPersistedState(path), /is not valid JSON .*--reset/s);
    assert.equal(readFileSync(path, "utf8"), "{ definitely not json");
  });
});

test("an unsupported version is rejected", () => {
  assert.throws(
    () => parsePersistedState({ version: 99, resources: {} }, "state.json"),
    /unsupported version 99/,
  );
});

test("resource entries that are not object arrays are rejected", () => {
  assert.throws(
    () => parsePersistedState({ version: 1, resources: { users: [1, 2] } }, "state.json"),
    /resources\.users must be an array of objects/,
  );
  assert.throws(
    () => parsePersistedState({ version: 1, resources: "users" }, "state.json"),
    /"resources" must be an object/,
  );
});

test("saving is atomic: no temp files are left behind", () => {
  withTempDir((directory) => {
    const path = join(directory, "state.json");
    const store = makeStore();
    savePersistedState(path, store.snapshot());
    savePersistedState(path, store.snapshot());
    assert.deepEqual(readdirSync(directory), ["state.json"]);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).version, 1);
  });
});
