#!/usr/bin/env node
// Fetches what the desktop app runs on, for this machine's platform and architecture, into
// runtime/ (shipped with the app) and .cache/ (used only to build it):
//
//   runtime/python/    Python 3.12 (python-build-standalone: relocatable, no system Python)
//   runtime/traefik/   the gateway's Traefik, at the version deploy/gateway/Dockerfile pins
//   runtime/node/      Linux only: Node 24, as the images run, for the TypeScript services. On
//                      Linux, sharp's libvips and Electron's binary each bring a GLib, and they
//                      collide (GLib-CRITICAL on every image); elsewhere Electron's own Node
//                      (24, with node:sqlite) runs them, saving the size of another Node.
//   .cache/uv/         uv, which installs the Python services' packages (scripts/stage.mjs)
//
// Each is skipped when it's already there at its version. Builds are native: run this on each
// platform the app is built for.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO = join(HERE, "../..");

const PYTHON = { version: "3.12.16", release: "20261124" };
const UV = "0.12.24";
const NODE = "24.23.0";
// The gateway's Traefik: the one the server's image is built from.
const TRAEFIK = readFileSync(join(REPO, "deploy/gateway/Dockerfile"), "utf8").match(
  /^FROM traefik:v(\S+)/m
)[1];

const PLATFORMS = {
  "linux-x64": {
    python: "x86_64-unknown-linux-gnu",
    uv: "x86_64-unknown-linux-gnu",
    traefik: "linux_amd64",
    node: "linux-x64",
  },
  "linux-arm64": {
    python: "aarch64-unknown-linux-gnu",
    uv: "aarch64-unknown-linux-gnu",
    traefik: "linux_arm64",
    node: "linux-arm64",
  },
  "darwin-x64": {
    python: "x86_64-apple-darwin",
    uv: "x86_64-apple-darwin",
    traefik: "darwin_amd64",
  },
  "darwin-arm64": {
    python: "aarch64-apple-darwin",
    uv: "aarch64-apple-darwin",
    traefik: "darwin_arm64",
  },
};
const target = PLATFORMS[`${process.platform}-${process.arch}`];
if (!target) {
  console.error(`No runtimes for ${process.platform}-${process.arch} (yet): Linux and macOS only.`);
  process.exit(1);
}

/** Download URL and unpack its .tar.gz into DEST (emptied first), keeping a VERSION marker. */
async function fetchInto(name, version, url, dest, strip = 0) {
  const marker = join(dest, ".version");
  if (existsSync(marker) && readFileSync(marker, "utf8") === version) {
    console.log(`${name} ${version}: already here`);
    return;
  }
  console.log(`${name} ${version}: ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const archive = join(dest, "..", `.${name}.tar.gz`);
  writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
  execFileSync("tar", ["-xzf", archive, "-C", dest, `--strip-components=${strip}`]);
  rmSync(archive);
  writeFileSync(marker, version);
}

await fetchInto(
  "python",
  `${PYTHON.version}+${PYTHON.release}`,
  `https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON.release}/` +
    `cpython-${PYTHON.version}+${PYTHON.release}-${target.python}-install_only_stripped.tar.gz`,
  join(HERE, "runtime/python"),
  1
);
await fetchInto(
  "traefik",
  TRAEFIK,
  `https://github.com/traefik/traefik/releases/download/v${TRAEFIK}/traefik_v${TRAEFIK}_${target.traefik}.tar.gz`,
  join(HERE, "runtime/traefik")
);
await fetchInto(
  "uv",
  UV,
  `https://github.com/astral-sh/uv/releases/download/${UV}/uv-${target.uv}.tar.gz`,
  join(HERE, ".cache/uv"),
  1
);
if (target.node) {
  await fetchInto(
    "node",
    NODE,
    `https://nodejs.org/dist/v${NODE}/node-v${NODE}-${target.node}.tar.gz`,
    join(HERE, "runtime/node"),
    1
  );
  // Only the binary is needed: not npm, corepack or the headers.
  for (const extra of ["include", "share", "lib", "bin/npm", "bin/npx", "bin/corepack"])
    rmSync(join(HERE, "runtime/node", extra), { recursive: true, force: true });
}
