import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { AppError } from "./errors.ts";
import { persistStore } from "./persist.ts";
import { isPlainObject, type ApiSpec } from "./spec.ts";
import { ConflictError, InvalidFieldError, Store } from "./store.ts";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_BODY_BYTES = 1024 * 1024;

export interface MockServerOptions {
  spec: ApiSpec;
  /** Pre-built store (e.g. after restoring persisted state). Defaults to a fresh one. */
  store?: Store;
  cors?: boolean;
  delayMs?: number;
  logger?: (line: string) => void;
  /** Save state after every mutation when set. */
  persistPath?: string;
  /** Injectable clock for persisted snapshots. */
  now?: () => Date;
}

export interface RunningServer {
  server: Server;
  store: Store;
  port: number;
  url: string;
  /** Swap in an edited spec, keeping data of resources that still exist. */
  reload(spec: ApiSpec): ReloadResult;
  close(): Promise<void>;
}

export interface ReloadResult {
  kept: string[];
  added: string[];
  removed: string[];
}

/** An HTTP error that maps directly onto a JSON error response. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;

  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function createMockServer(options: MockServerOptions): {
  server: Server;
  store: Store;
  reload(spec: ApiSpec): ReloadResult;
} {
  let store = options.store ?? new Store(options.spec);
  const cors = options.cors ?? false;
  const delayMs = options.delayMs ?? 0;
  const logger = options.logger ?? ((line: string) => console.log(line));
  const persistPath = options.persistPath;
  const now = options.now ?? (() => new Date());

  const corsHeaders = (): Record<string, string> =>
    cors
      ? {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
          "Access-Control-Expose-Headers": "ETag, Location",
          "Access-Control-Max-Age": "600",
        }
      : {};

  function persist(): void {
    if (persistPath === undefined) return;
    try {
      persistStore(persistPath, store, now());
    } catch (error) {
      throw new HttpError(
        500,
        "persist_failed",
        `change applied in memory but could not be saved to "${persistPath}": ${(error as Error).message}`,
      );
    }
  }

  function sendJson(
    res: ServerResponse,
    status: number,
    body: string,
    extra: Record<string, string> = {},
  ): number {
    const headers: Record<string, string> = {
      ...corsHeaders(),
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body)),
      ...extra,
    };
    res.writeHead(status, headers);
    res.end(body);
    return status;
  }

  function sendJsonWithEtag(
    req: IncomingMessage,
    res: ServerResponse,
    body: string,
  ): number {
    const etag = etagFor(body);
    if (isNotModified(req, etag)) {
      res.writeHead(304, { ...corsHeaders(), ETag: etag });
      res.end();
      return 304;
    }
    return sendJson(res, 200, body, { ETag: etag });
  }

  function sendEmpty(res: ServerResponse, status: number): number {
    res.writeHead(status, corsHeaders());
    res.end();
    return status;
  }

  function notFound(name: string, idField: string, id: string): HttpError {
    return new HttpError(404, "not_found", `${name} with ${idField} "${id}" was not found`);
  }

  async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      size += buffer.length;
      if (size > MAX_BODY_BYTES) {
        throw new HttpError(413, "payload_too_large", `request body exceeds ${MAX_BODY_BYTES} bytes`);
      }
      chunks.push(buffer);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (text.trim() === "") {
      throw new HttpError(400, "invalid_json", "request body is required - send a JSON object");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new HttpError(400, "invalid_json", `request body is not valid JSON: ${(error as Error).message}`);
    }
    if (!isPlainObject(parsed)) {
      throw new HttpError(400, "invalid_body", "request body must be a JSON object");
    }
    return parsed;
  }

  function intParam(url: URL, key: string, fallback: number, min: number, max: number): number {
    const raw = url.searchParams.get(key);
    if (raw === null || raw === "") return fallback;
    if (!/^\d+$/.test(raw)) {
      throw new HttpError(400, "invalid_query", `query parameter "${key}" must be a positive integer, got "${raw}"`);
    }
    const value = Number(raw);
    if (value < min || value > max) {
      throw new HttpError(400, "invalid_query", `query parameter "${key}" must be between ${min} and ${max}`);
    }
    return value;
  }

  async function collection(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    url: URL,
    name: string,
  ): Promise<number> {
    if (method === "GET") {
      const filters: Record<string, string[]> = {};
      for (const [key, value] of url.searchParams) {
        if (key === "q" || key === "sort" || key === "page" || key === "limit") continue;
        (filters[key] ??= []).push(value);
      }
      const query = {
        q: url.searchParams.get("q") ?? undefined,
        sort: url.searchParams.get("sort") ?? undefined,
        page: intParam(url, "page", 1, 1, Number.MAX_SAFE_INTEGER),
        limit: intParam(url, "limit", DEFAULT_LIMIT, 1, MAX_LIMIT),
        filters,
      };
      const { items, meta } = store.list(name, query);
      return sendJsonWithEtag(req, res, JSON.stringify({ data: items, meta }));
    }

    if (method === "POST") {
      const body = await readJsonBody(req);
      let item: Record<string, unknown>;
      try {
        item = store.create(name, body);
      } catch (error) {
        if (error instanceof InvalidFieldError) throw new HttpError(400, "invalid_body", error.message);
        if (error instanceof ConflictError) throw new HttpError(409, "conflict", error.message);
        throw error;
      }
      persist();
      const idField = store.getResource(name)!.idField;
      const location = `/${encodeURIComponent(name)}/${encodeURIComponent(String(item[idField]))}`;
      return sendJson(res, 201, JSON.stringify({ data: item }), { Location: location });
    }

    throw methodNotAllowed(["GET", "POST"]);
  }

  async function item(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    name: string,
    id: string,
  ): Promise<number> {
    const idField = store.getResource(name)!.idField;

    if (method === "GET") {
      const found = store.find(name, id);
      if (found === undefined) throw notFound(name, idField, id);
      return sendJsonWithEtag(req, res, JSON.stringify({ data: found }));
    }

    if (method === "PUT" || method === "PATCH") {
      const body = await readJsonBody(req);
      const updated = method === "PUT" ? store.replace(name, id, body) : store.patch(name, id, body);
      if (updated === undefined) throw notFound(name, idField, id);
      persist();
      return sendJson(res, 200, JSON.stringify({ data: updated }));
    }

    if (method === "DELETE") {
      if (!store.remove(name, id)) throw notFound(name, idField, id);
      persist();
      return sendEmpty(res, 204);
    }

    throw methodNotAllowed(["GET", "PUT", "PATCH", "DELETE"]);
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<number> {
    const rawMethod = (req.method ?? "GET").toUpperCase();
    // HEAD is GET without the body; node:http drops the body for HEAD itself.
    const method = rawMethod === "HEAD" ? "GET" : rawMethod;
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      throw new HttpError(400, "invalid_url", "request URL is malformed");
    }

    let segments: string[];
    try {
      segments = url.pathname.split("/").filter((part) => part.length > 0).map(decodeURIComponent);
    } catch {
      throw new HttpError(400, "invalid_path", "path contains invalid percent-encoding");
    }

    if (method === "OPTIONS" && cors) {
      return sendEmpty(res, 204);
    }

    if (segments.length === 0) {
      if (method !== "GET") throw methodNotAllowed(["GET"]);
      const body = JSON.stringify({
        name: "apiforge",
        endpoints: ["/_health", "/_spec"],
        resources: store.resourceNames(),
      });
      return sendJson(res, 200, body);
    }

    const head = segments[0]!;
    if (head === "_health") {
      if (segments.length > 1) throw new HttpError(404, "not_found", `no route for ${url.pathname}`);
      if (method !== "GET") throw methodNotAllowed(["GET"]);
      const body = JSON.stringify({
        status: "ok",
        uptime: Math.round(process.uptime()),
        resources: store.resourceNames().length,
        records: store.totalRecords(),
      });
      return sendJson(res, 200, body);
    }

    if (head === "_spec") {
      if (segments.length > 1) throw new HttpError(404, "not_found", `no route for ${url.pathname}`);
      if (method !== "GET") throw methodNotAllowed(["GET"]);
      const body = JSON.stringify({
        resources: store.resourceNames().map((name) => ({
          name,
          idField: store.getResource(name)!.idField,
          count: store.count(name),
        })),
      });
      return sendJson(res, 200, body);
    }

    if (store.getResource(head) === undefined) {
      throw new HttpError(404, "not_found", `no resource "${head}" - GET /_spec lists the available resources`);
    }

    const rest = segments.slice(1);
    if (rest.length === 0) return collection(req, res, method, url, head);
    if (rest.length === 1) return item(req, res, method, head, rest[0]!);
    throw new HttpError(404, "not_found", `no route for ${url.pathname}`);
  }

  const server = createServer((req, res) => {
    const startedAt = performance.now();
    void (async () => {
      let status = 500;
      try {
        if (delayMs > 0) await sleep(delayMs);
        status = await route(req, res);
      } catch (error) {
        if (error instanceof HttpError) {
          status = error.status;
          if (!res.headersSent) {
            sendJson(
              res,
              status,
              JSON.stringify({ error: { code: error.code, message: error.message } }),
              error.headers,
            );
          } else {
            res.destroy();
          }
        } else {
          status = 500;
          if (!res.headersSent) {
            sendJson(res, 500, JSON.stringify({ error: { code: "internal_error", message: "internal server error" } }));
          } else {
            res.destroy();
          }
        }
      } finally {
        const ms = Math.round(performance.now() - startedAt);
        logger(`${req.method ?? "?"} ${req.url ?? "/"} ${status} ${ms}ms`);
      }
    })();
  });

  const reload = (spec: ApiSpec): ReloadResult => {
    const { next, result } = reloadStore(store, spec, now());
    store = next;
    return result;
  };

  return { server, store, reload };
}

/**
 * Replaces the live store with one built from a new spec. Records of resources
 * that exist in both specs are carried over; new resources start from their
 * seeds and removed ones disappear.
 */
function reloadStore(current: Store, spec: ApiSpec, now: Date): { next: Store; result: ReloadResult } {
  const previousNames = current.resourceNames();
  const next = new Store(spec);
  const nextNames = next.resourceNames();
  const kept = previousNames.filter((name) => nextNames.includes(name));
  const snapshot = current.snapshot(now);
  const resources: Record<string, Record<string, unknown>[]> = {};
  for (const name of kept) resources[name] = snapshot.resources[name] ?? [];
  next.restore({ version: 1, savedAt: snapshot.savedAt, resources });
  return {
    next,
    result: {
      kept,
      added: nextNames.filter((name) => !previousNames.includes(name)),
      removed: previousNames.filter((name) => !nextNames.includes(name)),
    },
  };
}

/** Start the mock server and resolve once it is listening. */
export async function startMockServer(
  options: MockServerOptions & { port: number; host?: string },
): Promise<RunningServer> {
  const { server, store, reload } = createMockServer(options);
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
        reject(new AppError(`port ${options.port} is already in use - stop the other process or pass --port <number>`));
      } else {
        reject(error);
      }
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port, options.host);
  });

  const address = server.address() as AddressInfo;
  return {
    server,
    store,
    port: address.port,
    url: `http://localhost:${address.port}`,
    reload,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      }),
  };
}

function methodNotAllowed(allowed: string[]): HttpError {
  return new HttpError(
    405,
    "method_not_allowed",
    `method not allowed - try ${allowed.join(", ")}`,
    { Allow: allowed.join(", ") },
  );
}

function etagFor(body: string): string {
  return `"${createHash("sha1").update(body).digest("base64url")}"`;
}

function isNotModified(req: IncomingMessage, etag: string): boolean {
  const header = req.headers["if-none-match"];
  if (header === undefined) return false;
  return header
    .split(",")
    .map((tag) => tag.trim())
    .some((tag) => {
      if (tag === "*") return true;
      const normalized = tag.startsWith("W/") ? tag.slice(2) : tag;
      return normalized === etag;
    });
}
