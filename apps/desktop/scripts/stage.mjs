#!/usr/bin/env node
// Builds the services into stage/, as the desktop app runs them (after scripts/runtimes.mjs):
//
//   stage/services/<name>/  each TypeScript service, built and deployed with its production
//                           node_modules (as its image's `pnpm deploy`, only this platform's
//                           native packages), run on runtime/node
//   stage/python/<name>/    each Python service's packages, itself included, for the bundled
//                           Python (on PYTHONPATH); Playwright's driver without its own Node
//   stage/gateway/          the gateway's routes (deploy/gateway/routes.yml, as released, in JSON:
//                           the host's gateway reads it with no YAML parser)
//   stage/icons/            the PWA's icons, for the window and the tray
//   stage/version.json      the release it is (LUMINOUS_MONEY_VERSION, else `git describe`)
//
//   node scripts/stage.mjs [SERVICE...]   only those services (default: all); `pnpm services` runs it
//                                         (`pnpm stage` is pnpm's own command, for publishing)
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import yaml from "js-yaml";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO = join(HERE, "../..");
const STAGE = join(HERE, "stage");
const PYTHON = join(HERE, "runtime/python/bin/python3");
const UV = join(HERE, ".cache/uv/uv");

const NODE_SERVICES = ["auth", "app", "ai", "mcp", "lu", "remote"];
const PYTHON_SERVICES = ["ledger", "shops"];
const only = process.argv.slice(2);
const wanted = (name) => only.length === 0 || only.includes(name);

const run = (command, args, options = {}) =>
  execFileSync(command, args, { stdio: "inherit", cwd: REPO, ...options });

/**
 * Remove links that don't resolve inside `root`: pnpm hoists each service's link to its own
 * source (back into the repo), which nothing needs at run time, and which macOS's packaging
 * refuses once it dangles.
 */
function dropStrayLinks(root, dir = root) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      let target = null;
      try {
        target = realpathSync(path);
      } catch {}
      if (!target || !(target === root || target.startsWith(root + sep))) rmSync(path);
    } else if (entry.isDirectory() && !lstatSync(path).isSymbolicLink()) dropStrayLinks(root, path);
  }
}

/** Whether a package.json's `os` or `cpu` list (names, or `!name`s) allows `value`. */
const allows = (list, value) =>
  !Array.isArray(list) ||
  (list.some((entry) => entry.startsWith("!"))
    ? !list.includes(`!${value}`)
    : list.includes(value));

/**
 * Remove packages built for another platform: the workspace installs native binaries (sharp's,
 * node-datachannel's) for every platform the images run on (pnpm-workspace.yaml's
 * supportedArchitectures), and this app runs only on this one.
 */
function dropOtherPlatforms(root) {
  const store = join(root, "node_modules", ".pnpm");
  if (!existsSync(store)) return;
  for (const entry of readdirSync(store)) {
    const modules = join(store, entry, "node_modules");
    if (!existsSync(modules)) continue;
    const names = readdirSync(modules)
      .filter((name) => !name.startsWith("."))
      .flatMap((name) =>
        name.startsWith("@") ? readdirSync(join(modules, name)).map((n) => `${name}/${n}`) : [name]
      );
    // The package itself is the one that isn't a link to its dependencies.
    const own = names.find((name) => !lstatSync(join(modules, name)).isSymbolicLink());
    const manifest = own && join(modules, own, "package.json");
    if (!manifest || !existsSync(manifest)) continue;
    const { os, cpu, libc } = JSON.parse(readFileSync(manifest, "utf8"));
    const fits =
      allows(os, process.platform) &&
      allows(cpu, process.arch) &&
      (process.platform !== "linux" || allows(libc, "glibc"));
    if (!fits) rmSync(join(store, entry), { recursive: true, force: true });
  }
}

const nodeServices = NODE_SERVICES.filter(wanted);
if (nodeServices.length > 0) {
  console.log(`\n== building ${nodeServices.join(", ")}`);
  run(
    "pnpm",
    nodeServices.flatMap((name) => ["--filter", `@luminous-money/${name}...`]).concat("build")
  );
}
for (const name of nodeServices) {
  console.log(`\n== ${name}`);
  const out = join(STAGE, "services", name);
  // Deployed outside the workspace, then moved in: deploying into it upsets pnpm's check of the
  // workspace's own node_modules.
  const tmp = mkdtempSync(join(tmpdir(), `lm-${name}-`));
  run("pnpm", [
    "--filter",
    `@luminous-money/${name}`,
    "deploy",
    "--prod",
    "--legacy",
    join(tmp, name),
  ]);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(dirname(out), { recursive: true });
  cpSync(join(tmp, name), out, { recursive: true, verbatimSymlinks: true });
  rmSync(tmp, { recursive: true, force: true });
  dropOtherPlatforms(out);
  dropStrayLinks(realpathSync(out));
}
// `deploy --prod` leaves the workspace's install noted as production-only, so pnpm's next run
// would want to reinstall it so: note it whole again (nothing is fetched).
if (nodeServices.length > 0)
  run("pnpm", ["install", "--frozen-lockfile"], { env: { ...process.env, CI: "true" } });

for (const name of PYTHON_SERVICES.filter(wanted)) {
  console.log(`\n== ${name}`);
  const project = join(REPO, "services", name);
  const out = join(STAGE, "python", name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const requirements = join(STAGE, `.${name}-requirements.txt`);
  // Its locked dependencies (uv.lock), then itself, into a directory of its own.
  run(UV, [
    "export",
    "--frozen",
    "--no-dev",
    "--no-emit-project",
    "--no-hashes",
    "--project",
    project,
    "--output-file",
    requirements,
  ]);
  const install = ["pip", "install", "--python", PYTHON, "--target", out, "--compile-bytecode"];
  run(UV, [...install, "--requirement", requirements]);
  run(UV, [...install, "--no-deps", project]);
  rmSync(requirements);
  // Playwright's driver brings a Node of its own: it runs on runtime/node instead
  // (PLAYWRIGHT_NODEJS_PATH, services.ts).
  rmSync(join(out, "playwright", "driver", "node"), { force: true });
}

if (wanted("gateway")) {
  mkdirSync(join(STAGE, "gateway"), { recursive: true });
  const routes = yaml.load(readFileSync(join(REPO, "deploy/gateway/routes.yml"), "utf8"));
  writeFileSync(join(STAGE, "gateway/routes.json"), JSON.stringify(routes, null, 2) + "\n");
}

if (wanted("icons")) {
  mkdirSync(join(STAGE, "icons"), { recursive: true });
  for (const icon of ["icon-192.png", "icon-512.png"])
    cpSync(join(REPO, "services/app/public", icon), join(STAGE, "icons", icon));
}

const version =
  process.env.LUMINOUS_MONEY_VERSION ||
  execFileSync("git", ["describe", "--tags", "--always", "--dirty"], { cwd: REPO })
    .toString()
    .trim()
    .replace(/^v/, "");
writeFileSync(join(STAGE, "version.json"), JSON.stringify({ version }, null, 2) + "\n");
console.log(`\nStaged ${version}.`);
