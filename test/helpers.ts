import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createMockServer, type MockServerOptions, type ReloadResult } from "../src/server.ts";
import type { ApiSpec } from "../src/spec.ts";
import type { Store } from "../src/store.ts";

const here = dirname(fileURLToPath(import.meta.url));

export const projectRoot = join(here, "..");

export function fixture(name: string): string {
  return join(here, "fixtures", name);
}

export interface TestServer {
  base: string;
  server: Server;
  store: Store;
  logs: string[];
  reload(spec: ApiSpec): ReloadResult;
  close(): Promise<void>;
}

/** Start the mock server on an ephemeral port so tests never collide. */
export async function startTestServer(
  options: Partial<MockServerOptions> & Pick<MockServerOptions, "spec">,
): Promise<TestServer> {
  const logs: string[] = [];
  const { server, store, reload } = createMockServer({
    logger: (line) => logs.push(line),
    ...options,
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${address.port}`,
    server,
    store,
    logs,
    reload,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      }),
  };
}
