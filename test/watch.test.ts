import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ApiSpec } from "../src/spec.ts";
import { watchSpec } from "../src/watch.ts";

function sandbox(t: { after(fn: () => void): void }): { dir: string; specPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "apiforge-watch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, specPath: join(dir, "spec.json") };
}

function writeSpec(path: string, names: string[]): void {
  writeFileSync(
    path,
    JSON.stringify({ resources: names.map((name) => ({ name, seed: [{ id: 1 }] })) }),
  );
}

test("watchSpec re-reads the spec on each change and stops when asked", (t) => {
  const { specPath } = sandbox(t);
  writeSpec(specPath, ["users"]);

  let trigger: (() => void) | undefined;
  let stopped = false;
  const loaded: ApiSpec[] = [];
  const stop = watchSpec(
    specPath,
    (spec) => loaded.push(spec),
    (message) => assert.fail(`unexpected error: ${message}`),
    (path, onChange) => {
      assert.equal(path, specPath);
      trigger = onChange;
      return () => {
        stopped = true;
      };
    },
  );

  assert.ok(trigger !== undefined);
  trigger();
  writeSpec(specPath, ["users", "tags"]);
  trigger();
  assert.deepEqual(loaded.map((spec) => spec.resources.map((resource) => resource.name)), [
    ["users"],
    ["users", "tags"],
  ]);

  stop();
  assert.equal(stopped, true);
});

test("watchSpec reports a broken edit and keeps the last good spec", (t) => {
  const { specPath } = sandbox(t);
  writeSpec(specPath, ["users"]);

  let trigger: (() => void) | undefined;
  const loaded: ApiSpec[] = [];
  const errors: string[] = [];
  watchSpec(specPath, (spec) => loaded.push(spec), (message) => errors.push(message), (_path, onChange) => {
    trigger = onChange;
    return () => {};
  });

  trigger!();
  const before = loaded.length;
  writeFileSync(specPath, "{ nope");
  trigger!();
  assert.equal(loaded.length, before);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /not valid JSON/);

  // A later good edit recovers.
  writeSpec(specPath, ["users", "tags"]);
  trigger!();
  assert.equal(loaded.length, before + 1);
  assert.equal(loaded.at(-1)!.resources.length, 2);
});
