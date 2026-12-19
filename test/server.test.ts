import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadPersistedState } from "../src/persist.ts";
import { startMockServer, type MockServerOptions } from "../src/server.ts";
import { readSpecFile } from "../src/spec.ts";
import { Store } from "../src/store.ts";
import { fixture, startTestServer, type TestServer } from "./helpers.ts";

const spec = readSpecFile(fixture("users-spec.json"));

async function withServer(
  run: (server: TestServer) => Promise<void>,
  options: Partial<MockServerOptions> = {},
): Promise<void> {
  const server = await startTestServer({ spec, ...options });
  try {
    await run(server);
  } finally {
    await server.close();
  }
}

async function getJson<T = Record<string, unknown>>(url: string): Promise<{ response: Response; body: T }> {
  const response = await fetch(url);
  return { response, body: (await response.json()) as T };
}

test("GET /_health reports ok with resource and record counts", async () => {
  await withServer(async ({ base }) => {
    const { response, body } = await getJson<{ status: string; resources: number; records: number }>(
      `${base}/_health`,
    );
    assert.equal(response.status, 200);
    assert.equal(body.status, "ok");
    assert.equal(body.resources, 2);
    assert.equal(body.records, 5);
  });
});

test("GET /_spec describes resources with idField and live counts", async () => {
  await withServer(async ({ base }) => {
    const { response, body } = await getJson<{ resources: { name: string; idField: string; count: number }[] }>(
      `${base}/_spec`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(body.resources, [
      { name: "users", idField: "id", count: 3 },
      { name: "posts", idField: "id", count: 2 },
    ]);
  });
});

test("GET / returns service info", async () => {
  await withServer(async ({ base }) => {
    const { response, body } = await getJson<{ name: string; resources: string[] }>(`${base}/`);
    assert.equal(response.status, 200);
    assert.equal(body.name, "apiforge");
    assert.deepEqual(body.resources, ["users", "posts"]);
  });
});

test("GET /users lists every record with pagination metadata", async () => {
  await withServer(async ({ base }) => {
    const { response, body } = await getJson<{ data: unknown[]; meta: Record<string, number> }>(
      `${base}/users`,
    );
    assert.equal(response.status, 200);
    assert.equal(body.data.length, 3);
    assert.deepEqual(body.meta, { page: 1, limit: 20, total: 3, totalPages: 1 });
  });
});

test("GET /users?q= filters case-insensitively", async () => {
  await withServer(async ({ base }) => {
    const { body } = await getJson<{ data: { id: number }[] }>(`${base}/users?q=GRACE`);
    assert.deepEqual(body.data.map((user) => user.id), [2]);
    const none = await getJson<{ data: unknown[] }>(`${base}/users?q=zebra`);
    assert.equal(none.body.data.length, 0);
  });
});

test("GET /users?sort= orders ascending and descending", async () => {
  await withServer(async ({ base }) => {
    const ascending = await getJson<{ data: { name: string }[] }>(`${base}/users?sort=name`);
    assert.deepEqual(
      ascending.body.data.map((user) => user.name),
      ["Ada Lovelace", "Grace Hopper", "Linus Torvalds"],
    );
    const descending = await getJson<{ data: { name: string }[] }>(`${base}/users?sort=-name`);
    assert.equal(descending.body.data[0]!.name, "Linus Torvalds");
  });
});

test("GET /users?page=&limit= paginates", async () => {
  await withServer(async ({ base }) => {
    const { body } = await getJson<{ data: unknown[]; meta: Record<string, number> }>(
      `${base}/users?page=2&limit=2`,
    );
    assert.equal(body.data.length, 1);
    assert.deepEqual(body.meta, { page: 2, limit: 2, total: 3, totalPages: 2 });
  });
});

test("GET /users rejects a bad limit or page with 400", async () => {
  await withServer(async ({ base }) => {
    for (const query of ["limit=0", "limit=abc", "limit=1000", "page=0"]) {
      const { response, body } = await getJson<{ error: { code: string; message: string } }>(
        `${base}/users?${query}`,
      );
      assert.equal(response.status, 400, query);
      assert.equal(body.error.code, "invalid_query");
      assert.match(body.error.message, /query parameter/);
    }
  });
});

test("extra query parameters filter on exact field values", async () => {
  await withServer(async ({ base }) => {
    const admin = await getJson<{ data: { id: number }[] }>(`${base}/users?role=admin`);
    assert.deepEqual(admin.body.data.map((user) => user.id), [1]);

    const published = await getJson<{ data: { id: string }[] }>(`${base}/posts?published=true`);
    assert.deepEqual(published.body.data.map((post) => post.id), ["p1"]);

    // Repeated values for one field are OR; different fields are AND.
    const either = await getJson<{ data: { id: number }[] }>(`${base}/users?role=admin&role=viewer`);
    assert.deepEqual(either.body.data.map((user) => user.id), [1, 3]);
    const both = await getJson<{ data: { id: number }[] }>(`${base}/users?role=admin&id=1`);
    assert.deepEqual(both.body.data.map((user) => user.id), [1]);

    const none = await getJson<{ data: unknown[] }>(`${base}/users?role=nobody`);
    assert.equal(none.body.data.length, 0);
  });
});

test("HEAD answers like GET without a body", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users`, { method: "HEAD" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(await response.text(), "");
    const missing = await fetch(`${base}/users/99`, { method: "HEAD" });
    assert.equal(missing.status, 404);
  });
});

test("GET /users/:id returns the record with an ETag", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users/1`);
    assert.equal(response.status, 200);
    const etag = response.headers.get("etag");
    assert.match(etag ?? "", /^"[^"]+"$/);
    const body = (await response.json()) as { data: { name: string } };
    assert.equal(body.data.name, "Ada Lovelace");
  });
});

test("If-None-Match returns 304 with no body", async () => {
  await withServer(async ({ base }) => {
    const first = await fetch(`${base}/users/1`);
    const etag = first.headers.get("etag")!;
    await first.text();

    const cached = await fetch(`${base}/users/1`, { headers: { "If-None-Match": etag } });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.get("etag"), etag);
    assert.equal(await cached.text(), "");

    const weak = await fetch(`${base}/users/1`, { headers: { "If-None-Match": `W/${etag}` } });
    assert.equal(weak.status, 304);
    await weak.text();

    const stale = await fetch(`${base}/users/1`, { headers: { "If-None-Match": '"other"' } });
    assert.equal(stale.status, 200);
    await stale.text();
  });
});

test("GET /users/:id returns a 404 envelope for unknown ids", async () => {
  await withServer(async ({ base }) => {
    const { response, body } = await getJson<{ error: { code: string; message: string } }>(
      `${base}/users/999`,
    );
    assert.equal(response.status, 404);
    assert.equal(body.error.code, "not_found");
    assert.match(body.error.message, /users with id "999" was not found/);
  });
});

test("POST /users creates a record with an auto id and Location", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "New User", email: "new@example.com" }),
    });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("location"), "/users/4");
    const body = (await response.json()) as { data: { id: number; name: string } };
    assert.equal(body.data.id, 4);

    const fetched = await getJson<{ data: { name: string } }>(`${base}/users/4`);
    assert.equal(fetched.response.status, 200);
    assert.equal(fetched.body.data.name, "New User");
  });
});

test("POST rejects invalid JSON and non-object bodies with 400", async () => {
  await withServer(async ({ base }) => {
    const invalid = await fetch(`${base}/users`, { method: "POST", body: "{ nope" });
    assert.equal(invalid.status, 400);
    assert.equal(((await invalid.json()) as { error: { code: string } }).error.code, "invalid_json");

    const array = await fetch(`${base}/users`, { method: "POST", body: JSON.stringify([1, 2]) });
    assert.equal(array.status, 400);
    assert.equal(((await array.json()) as { error: { code: string } }).error.code, "invalid_body");

    const empty = await fetch(`${base}/users`, { method: "POST" });
    assert.equal(empty.status, 400);
    await empty.text();
  });
});

test("POST with an existing id returns 409 conflict", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users`, {
      method: "POST",
      body: JSON.stringify({ id: 1, name: "Clone" }),
    });
    assert.equal(response.status, 409);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, "conflict");
  });
});

test("POST with a non-scalar id returns 400", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users`, {
      method: "POST",
      body: JSON.stringify({ id: true, name: "Bad id" }),
    });
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string; message: string } };
    assert.equal(body.error.code, "invalid_body");
    assert.match(body.error.message, /must be a string or number/);
  });
});

test("PUT /users/:id replaces a record", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users/2`, {
      method: "PUT",
      body: JSON.stringify({ id: 999, name: "Replaced" }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: Record<string, unknown> };
    assert.equal(body.data.id, 2);
    assert.equal(body.data.name, "Replaced");
    assert.equal(body.data.email, undefined);

    const fetched = await getJson<{ data: Record<string, unknown> }>(`${base}/users/2`);
    assert.deepEqual(fetched.body.data, { id: 2, name: "Replaced" });
  });
});

test("PUT /users/:id returns 404 when missing", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users/404`, { method: "PUT", body: JSON.stringify({ name: "x" }) });
    assert.equal(response.status, 404);
    await response.text();
  });
});

test("PATCH /users/:id merges fields and keeps the id", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users/1`, {
      method: "PATCH",
      body: JSON.stringify({ id: 77, city: "Paris" }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: Record<string, unknown> };
    assert.equal(body.data.id, 1);
    assert.equal(body.data.city, "Paris");
    assert.equal(body.data.name, "Ada Lovelace");
  });
});

test("PATCH /users/:id returns 404 when missing", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users/404`, { method: "PATCH", body: JSON.stringify({ name: "x" }) });
    assert.equal(response.status, 404);
    await response.text();
  });
});

test("DELETE /users/:id returns 204 and removes the record", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users/3`, { method: "DELETE" });
    assert.equal(response.status, 204);
    assert.equal(await response.text(), "");

    const fetched = await fetch(`${base}/users/3`);
    assert.equal(fetched.status, 404);
    await fetched.text();

    const again = await fetch(`${base}/users/3`, { method: "DELETE" });
    assert.equal(again.status, 404);
    await again.text();
  });
});

test("unknown resources and deep routes return 404", async () => {
  await withServer(async ({ base }) => {
    for (const path of ["/nope", "/users/1/extra", "/_health/extra"]) {
      const response = await fetch(`${base}${path}`);
      assert.equal(response.status, 404, path);
      const body = (await response.json()) as { error: { code: string } };
      assert.equal(body.error.code, "not_found");
    }
  });
});

test("unsupported methods return 405 with an Allow header", async () => {
  await withServer(async ({ base }) => {
    const onCollection = await fetch(`${base}/users`, { method: "DELETE" });
    assert.equal(onCollection.status, 405);
    assert.equal(onCollection.headers.get("allow"), "GET, POST");
    await onCollection.text();

    const onItem = await fetch(`${base}/users/1`, { method: "POST", body: "{}" });
    assert.equal(onItem.status, 405);
    assert.equal(onItem.headers.get("allow"), "GET, PUT, PATCH, DELETE");
    await onItem.text();

    const onHealth = await fetch(`${base}/_health`, { method: "POST" });
    assert.equal(onHealth.status, 405);
    await onHealth.text();
  });
});

test("CORS headers and preflight are enabled by --cors", async () => {
  await withServer(
    async ({ base }) => {
      const response = await fetch(`${base}/users`);
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      assert.match(response.headers.get("access-control-expose-headers") ?? "", /ETag/);
      await response.text();

      const preflight = await fetch(`${base}/users`, {
        method: "OPTIONS",
        headers: { origin: "http://example.com", "access-control-request-method": "POST" },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
      assert.match(preflight.headers.get("access-control-allow-methods") ?? "", /POST/);

      const missing = await fetch(`${base}/nope`);
      assert.equal(missing.status, 404);
      assert.equal(missing.headers.get("access-control-allow-origin"), "*");
      await missing.text();
    },
    { cors: true },
  );
});

test("without --cors no CORS headers are sent and OPTIONS is not allowed", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users`);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    await response.text();

    const options = await fetch(`${base}/users`, { method: "OPTIONS" });
    assert.equal(options.status, 405);
    await options.text();
  });
});

test("--delay adds artificial latency", async () => {
  await withServer(
    async ({ base }) => {
      const started = Date.now();
      const response = await fetch(`${base}/_health`);
      await response.text();
      const elapsed = Date.now() - started;
      assert.ok(elapsed >= 60, `expected >= 60ms, got ${elapsed}ms`);
    },
    { delayMs: 80 },
  );
});

test("logs one line per request with method, path, status and duration", async () => {
  await withServer(async ({ base, logs }) => {
    const ok = await fetch(`${base}/users/1`);
    await ok.text();
    const missing = await fetch(`${base}/users/999`);
    await missing.text();

    assert.equal(logs.length, 2);
    assert.match(logs[0]!, /^GET \/users\/1 200 \d+ms$/);
    assert.match(logs[1]!, /^GET \/users\/999 404 \d+ms$/);
  });
});

test("--persist saves mutations and the state can be restored", async () => {
  const directory = mkdtempSync(join(tmpdir(), "apiforge-server-"));
  const persistPath = join(directory, "state.json");
  try {
    await withServer(
      async ({ base }) => {
        const response = await fetch(`${base}/users`, {
          method: "POST",
          body: JSON.stringify({ name: "Persisted" }),
        });
        assert.equal(response.status, 201);
        await response.text();
      },
      { persistPath },
    );

    const state = loadPersistedState(persistPath)!;
    assert.equal(state.resources.users!.length, 4);
    const restored = new Store(spec);
    restored.restore(state);
    assert.equal(restored.find("users", "4")!.name, "Persisted");
    assert.equal(JSON.parse(readFileSync(persistPath, "utf8")).version, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("invalid percent-encoding in the path returns 400", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users/%ZZ`);
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, "invalid_path");
  });
});

test("trailing slashes are accepted", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/users/`);
    assert.equal(response.status, 200);
    await response.text();
  });
});

test("a busy port produces an actionable error", async () => {
  const first = await startMockServer({ spec, port: 0, logger: () => {} });
  try {
    await assert.rejects(
      () => startMockServer({ spec, port: first.port, logger: () => {} }),
      new RegExp(`port ${first.port} is already in use`),
    );
  } finally {
    await first.close();
  }
});
