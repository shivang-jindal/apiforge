import { unwatchFile, watchFile } from "node:fs";
import { readSpecFile, type ApiSpec } from "./spec.ts";

export type WatchFn = (path: string, onChange: () => void) => () => void;

/** fs.watchFile polls mtime/size; it fires once per actual change. */
export const fsWatch: WatchFn = (path, onChange) => {
  const listener = (): void => onChange();
  watchFile(path, { interval: 250 }, listener);
  return () => unwatchFile(path, listener);
};

/**
 * Re-reads the spec on every change. A broken edit (invalid JSON, bad shape)
 * is reported and the previously loaded spec stays live. Returns a stop function.
 */
export function watchSpec(
  specPath: string,
  onSpec: (spec: ApiSpec) => void,
  onError: (message: string) => void,
  watch: WatchFn = fsWatch,
): () => void {
  return watch(specPath, () => {
    try {
      onSpec(readSpecFile(specPath));
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  });
}
