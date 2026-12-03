/**
 * What the relay serves to phones, built from web/ (scripts/build-web.mjs): the loader (for any
 * path a service worker doesn't handle), its script, styles and icon, and the service worker.
 * Each file's SHA-256 is listed in relay-web.sha256, which every release publishes, so an
 * instance can check what its relay serves (the relay watch). The files never vary by request;
 * only `/ui/sw.js` gets a last line naming the paired instance's version.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type WebFile = { body: Uint8Array; type: string };

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
};

/** The served path of each built file, as relay-web.sha256 lists them. */
export function loadWeb(dir = join(dirname(fileURLToPath(import.meta.url)), "web")) {
  const sums = readFileSync(join(dir, "relay-web.sha256"), "utf8");
  const files = new Map<string, WebFile>();
  const hashes: Record<string, string> = {};
  for (const line of sums.split("\n")) {
    const match = line.match(/^([0-9a-f]{64}) {2}(\S+)$/);
    if (!match) continue;
    const [, hash, path] = match as unknown as [string, string, string];
    const file = path === "/" ? "index.html" : path.slice(1);
    const extension = file.split(".").at(-1)!;
    files.set(path, { body: readFileSync(join(dir, file)), type: TYPES[extension]! });
    hashes[path] = hash;
  }
  return { files, hashes, sums };
}
