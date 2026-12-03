/**
 * Builds what the relay serves to phones (web/) into dist/web, and lists each file's SHA-256 by
 * the path it's served at, in dist/web/relay-web.sha256 (`sha256sum`'s format). Each release
 * publishes that list, so an instance can check what its relay serves. Not minified: what
 * phones run should be readable by anyone who wants to check it.
 */
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist/web");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "_relay"), { recursive: true });

const common = {
  bundle: true,
  target: "es2022",
  platform: "browser",
  legalComments: "inline",
  logLevel: "warning",
};
await build({
  ...common,
  entryPoints: [join(root, "web/loader.ts")],
  format: "esm",
  outfile: join(out, "_relay/loader.js"),
});
await build({
  ...common,
  entryPoints: [join(root, "web/connector.ts")],
  format: "esm",
  outfile: join(out, "_relay/connector.js"),
});
// A service worker is a classic script.
await build({
  ...common,
  entryPoints: [join(root, "web/sw.ts")],
  format: "iife",
  outfile: join(out, "relay-sw.js"),
});
copyFileSync(join(root, "web/index.html"), join(out, "index.html"));
copyFileSync(join(root, "web/loader.css"), join(out, "_relay/loader.css"));
copyFileSync(join(root, "../app/public/icon.svg"), join(out, "_relay/icon.svg"));

const served = {
  "/": "index.html",
  "/_relay/loader.js": "_relay/loader.js",
  "/_relay/loader.css": "_relay/loader.css",
  "/_relay/connector.js": "_relay/connector.js",
  "/_relay/icon.svg": "_relay/icon.svg",
  "/relay-sw.js": "relay-sw.js",
};
const sums = Object.entries(served)
  .map(
    ([path, file]) =>
      `${createHash("sha256")
        .update(readFileSync(join(out, file)))
        .digest("hex")}  ${path}`
  )
  .join("\n");
writeFileSync(join(out, "relay-web.sha256"), sums + "\n");
console.log(sums);
