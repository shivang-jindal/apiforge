import assert from "node:assert/strict";
import test from "node:test";
import type { ApiSpec } from "../src/spec.ts";
import { readSpecFile } from "../src/spec.ts";
import { fixture, startTestServer } from "./helpers.ts";

const USER = {
  id: 99,
  name: "New Person",
  email: "new@example.com",
  role: "viewer",
  createdAt: "2026-01-01T00:00:00.000Z",
};

test("reload swaps the spec but keeps data of surviving resources", async () => {
  const spec = readSpecFile(fixture("users-spec.json"));
  const server = await startTestServer({ spec });
  try {
    const created = await fetch(`${server.base}/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(USER),
    });
    assert.equal(created.status, 201);

    const next: ApiSpec = structuredClone(spec);
    next.resources = next.resources.filter((resource) => resource.name !== "posts");
    next.resources.push({ name: "tags", idField: "id", seed: [{ id: 1, label: "hot" }] });

    const result = server.reload(next);
    assert.deepEqual(result.kept, ["users"]);
    assert.deepEqual(result.added, ["tags"]);
    assert.deepEqual(result.removed, ["posts"]);

    const exposed = (await (await fetch(`${server.base}/_spec`)).json()) as {
      resources: { name: string; count: number }[];
    };
    assert.deepEqual(exposed.resources.map((resource) => resource.name), ["users", "tags"]);

    // The record created before the reload survived, and removed resources are gone.
    const user = await fetch(`${server.base}/users/99`);
    assert.equal(user.status, 200);
    assert.equal((await user.json() as { data: { name: string } }).data.name, "New Person");
    assert.equal((await fetch(`${server.base}/posts`)).status, 404);

    // New resources start from their seeds.
    const tags = (await (await fetch(`${server.base}/tags`)).json()) as { data: unknown[] };
    assert.deepEqual(tags.data, [{ id: 1, label: "hot" }]);
  } finally {
    await server.close();
  }
});

test("reload keeps the current data when the resource is unchanged", async () => {
  const spec = readSpecFile(fixture("users-spec.json"));
  const server = await startTestServer({ spec });
  try {
    await fetch(`${server.base}/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(USER),
    });
    const next: ApiSpec = structuredClone(spec);
    next.resources[0]!.seed.push({ id: 100, name: "Seeded Later" });

    const result = server.reload(next);
    assert.deepEqual(result.kept, ["users", "posts"]);
    assert.deepEqual(result.added, []);
    assert.deepEqual(result.removed, []);

    const list = (await (await fetch(`${server.base}/users`)).json()) as { data: { id: number }[] };
    const ids = list.data.map((item) => item.id);
    assert.ok(ids.includes(99), "created record kept");
    assert.ok(!ids.includes(100), "seed changes do not overwrite live data");
  } finally {
    await server.close();
  }
});
