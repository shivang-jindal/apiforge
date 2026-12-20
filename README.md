# apiforge

Spin up a **mock REST API from a JSON spec** - one file, one command, zero dependencies.

apiforge is an open-source replacement for paid mock-API services such as Mockoon Cloud and
Postman mock servers. Write down your resources and some seed data, run `apiforge serve`, and
every resource gets full CRUD, filtering, sorting, pagination, ETags, CORS and optional
persistence - using only Node's built-in `node:http`.

Requires **Node 24** (it runs the TypeScript sources directly via native type stripping).

## Quick start

```bash
# spec.json
cat > spec.json <<'JSON'
{
  "resources": [
    {
      "name": "users",
      "seed": [
        { "id": 1, "name": "Ada Lovelace", "email": "ada@example.com" },
        { "id": 2, "name": "Grace Hopper", "email": "grace@example.com" }
      ]
    }
  ]
}
JSON

apiforge serve spec.json --port 4400
```

```bash
curl http://localhost:4400/users
curl http://localhost:4400/users/1
curl -X POST http://localhost:4400/users -d '{"name":"New User"}'
curl "http://localhost:4400/users?q=grace&sort=-name&page=1&limit=10"
```

Run it straight from a checkout:

```bash
node src/cli.ts serve spec.json --port 4400 --cors
# or make the apiforge command available globally
npm link
```

## Spec format

```json
{
  "resources": [
    {
      "name": "users",
      "idField": "id",
      "seed": [
        { "id": 1, "name": "Ada Lovelace" },
        { "id": 2, "name": "Grace Hopper" }
      ]
    },
    {
      "name": "posts",
      "seed": [{ "slug": "hello", "title": "Hello world" }],
      "idField": "slug"
    }
  ]
}
```

| Key | Required | Meaning |
| --- | --- | --- |
| `resources` | yes | Array of resources, at least one. |
| `resources[].name` | yes | URL-safe name (letters, digits, `-`, `_`) used as the route. Must be unique, case-insensitively. |
| `resources[].seed` | no | Array of objects. Defaults to `[]`. |
| `resources[].idField` | no | Name of the identifier field in seed records. Defaults to `id`. |

Every seed record must contain the resource's `idField`, and ids must be unique
strings or numbers. `apiforge check` reports unknown keys and every other problem at once:

```console
$ apiforge check spec.json
apiforge: spec file "spec.json" is invalid:
  - resources[0].seed[0].id: missing idField "id"
  - resources[1].name: duplicate resource name "users" (already used by resources[0])
```

## Endpoints

Each resource `users` gets:

| Method | Path | Behaviour |
| --- | --- | --- |
| `GET` | `/users` | List with `?q=&sort=&page=&limit=` and pagination metadata. |
| `GET` | `/users/:id` | One record, with an `ETag`; honours `If-None-Match` (304). |
| `POST` | `/users` | Create. Missing id is generated (`max numeric id + 1`, or a UUID when ids are strings). Returns 201 + `Location`. |
| `PUT` | `/users/:id` | Replace the record. The path id wins over any id in the body. |
| `PATCH` | `/users/:id` | Merge fields into the record. The id never changes. |
| `DELETE` | `/users/:id` | Remove the record. Returns 204. |

Service endpoints:

- `GET /_health` - `{ "status": "ok", "uptime": 12, "resources": 2, "records": 5 }`
- `GET /_spec` - live description of each resource: `{ "name", "idField", "count" }`
- `GET /` - service info and resource names

Supported status codes: `200`, `201`, `204`, `304`, `400`, `404`, `405` (with `Allow`),
`409` (duplicate id), `413` (body over 1 MiB) and `500` (e.g. a failed persist write).

### List query parameters

| Parameter | Default | Meaning |
| --- | --- | --- |
| `q` | - | Case-insensitive substring match against every scalar field. |
| `sort` | - | Field name; prefix with `-` for descending. Missing values sort last. |
| `page` | `1` | 1-based page number. |
| `limit` | `20` | Page size, 1-100. |
| any other name | - | Exact match on that field (`?role=admin`); repeat it for OR (`?role=admin&role=user`). |

Invalid values return `400` with a clear message. `HEAD` works wherever `GET` does, without a body.

### Response shapes

```json
{ "data": { "id": 1, "name": "Ada" } }
{ "data": [ ... ], "meta": { "page": 1, "limit": 20, "total": 3, "totalPages": 1 } }
{ "error": { "code": "not_found", "message": "users with id \"99\" was not found" } }
```

## CLI

```console
$ apiforge --help
```

```
apiforge serve <spec.json> [options]
apiforge check <spec.json>
apiforge seed <spec.json> --resource <name> [options]
```

### `serve`

| Flag | Default | Meaning |
| --- | --- | --- |
| `--port <n>` | `4400` | Port to listen on. `0` picks a free port and prints it. |
| `--delay <ms>` | `0` | Artificial latency added to every response. |
| `--cors` | off | Send permissive CORS headers and answer `OPTIONS` preflights with 204. |
| `--persist <file>` | - | Load state from the file at startup and save after every mutation. |
| `--reset` | off | Ignore saved state and reseed from the spec (overwrites the persist file). |
| `--watch` | off | Re-read the spec file when it changes and swap it in without restarting. |

Every request is logged to stdout as `METHOD PATH STATUS MSms`:

```
GET /users 200 3ms
POST /users 201 8ms
GET /users/99 404 1ms
```

Mutations live in memory for the session. With `--persist state.json`, the full state is
written atomically (temp file + rename) after each change and restored on the next run.

With `--watch`, editing the spec file reloads it in place: resources that still exist keep
their live records (including anything created over HTTP), new resources start from their
seeds, and removed resources disappear. A broken edit is reported and the old spec keeps
serving:

```sh
apiforge serve spec.json --watch
# ... edit spec.json ...
apiforge reloaded spec.json: 2 kept, 1 added, 0 removed
```

### `check`

Validates a spec and prints a summary, or every problem found (exit code 1):

```console
$ apiforge check spec.json
ok: 2 resource(s), 5 seed record(s)
```

### `seed`

Generates realistic fake records (names, emails, dates, and more - all from fixed word lists)
for one resource and prints the updated spec to stdout:

```console
$ apiforge seed spec.json --resource users --count 100 --seed 7 > seeded.json
```

`--seed` makes the output deterministic. Without it a random seed is used.
If a resource already has seed records, their field names are used as the template;
otherwise `name`, `email` and `createdAt` are generated.

## Examples

```bash
# start with CORS and 150ms latency, persisting to disk
apiforge serve spec.json --cors --delay 150 --persist state.json

# create
curl -i -X POST http://localhost:4400/users \
  -H 'content-type: application/json' \
  -d '{"name":"Katherine Johnson","role":"admin"}'

# read one (ETag caching)
curl -i http://localhost:4400/users/1
curl -i http://localhost:4400/users/1 -H 'If-None-Match: "<etag from above>"'

# update
curl -X PATCH http://localhost:4400/users/1 -d '{"role":"editor"}'
curl -X PUT http://localhost:4400/users/2 -d '{"name":"Grace B. Hopper"}'

# delete
curl -X DELETE http://localhost:4400/users/2

# list with search, sort and paging
curl "http://localhost:4400/users?q=ada&sort=-name&page=1&limit=5"
```

## What apiforge does not do

Honest limits - this is a mock server, not a gateway:

- No authentication, TLS, WebSockets or gRPC.
- No request-body schema validation: any JSON object is accepted as a record.
- One process, in-memory state; no multi-user sharing (that is what `--persist` is for).
- Nested routes (`/users/1/posts`) are not supported - model related data as separate resources.
- Specs are strict JSON, no comments or JSON5.

## Layout

```
src/cli.ts       argument parsing, help, command dispatch
src/args.ts      strict argv parser
src/spec.ts      spec validation and loading
src/store.ts     in-memory CRUD store, filtering, sorting, paging
src/server.ts    node:http server, routing, ETags, CORS, errors
src/persist.ts   atomic state file load/save
src/fake.ts      deterministic fake seed data
test/            node:test suites spinning real servers on ephemeral ports
```

## Development

```bash
node --test test/*.test.ts   # or: npm test
```

No build step, no dependencies - Node 24 runs the TypeScript directly.
CI (`.github/workflows/ci.yml`) runs the suite on Node 24 for every push and pull request.

## License

MIT - see [LICENSE](LICENSE).
