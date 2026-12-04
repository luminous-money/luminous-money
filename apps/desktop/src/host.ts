/**
 * The host (`dist/host-main.js`, run as plain Node): runs the stack with no window, so the books
 * keep running when the window closes or the app crashes or updates. The app starts it (or finds
 * it running), and talks to it on its control socket (control.ts). One runs at a time: a second
 * finds the socket answering, or taken, and exits.
 *
 * Before a new version's first start it backs up (the version it last ran is noted in
 * data/desktop-version.json), as `luminous-money upgrade` does. Daily backups run at the
 * settings' time.
 */
import { execFile } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";

import { due, lastBackup, listBackups, makeBackup, restoreBackup } from "./backups.js";
import { call, Refusal, serveControl, type Routes } from "./control.js";
import { startGateway, type RoutesFile } from "./gateway.js";
import { home, node, paths, version } from "./paths.js";
import { freePort } from "./ports.js";
import { commonEnv, SERVICES, type Ports } from "./services.js";
import {
  change,
  EDITABLE,
  loadSettings,
  problems,
  readSettings,
  settingsVersion,
  setUp,
  StaleSettings,
  type Settings,
} from "./settings.js";
import { Supervisor } from "./supervisor.js";

const run = promisify(execFile);

export type Status = {
  version: string;
  origin: string;
  /** Every service healthy. */
  ready: boolean;
  /** Why it couldn't start, if it couldn't. */
  failure: string | null;
  /** What it's doing that the window should wait for (a backup before an upgrade, a restore). */
  busy: string | null;
  services: Record<string, string>;
  backup: { made_at: string; version: string } | null;
  setup: boolean;
  home: string;
  /** Remote access: off, or its endpoint's word on its tunnel (null while it starts). */
  remote: RemoteStatus;
};

export type RemoteStatus =
  | { access: "off" }
  | {
      access: "on";
      tunnel: "connecting" | "connected" | "offline" | null;
      error: string | null;
      relay: string | null;
      watch: { state: string; detail: string | null } | null;
    };

/** What the Settings window may ask of the endpoint (through the host's `POST /remote`). */
const REMOTE_CALLS =
  /^(GET \/status|(POST|GET|DELETE) \/pairing|GET \/devices|(PATCH|DELETE) \/devices\/[A-Za-z0-9_-]{1,64}|DELETE \/devices|POST \/identity|POST \/reconnect)$/;

/** Whether a host answers on the socket already. */
async function answering(): Promise<boolean> {
  try {
    await call(paths.socket(), "GET", "/status", undefined, 2000);
    return true;
  } catch {
    return false;
  }
}

export async function runHost(): Promise<void> {
  if (await answering()) {
    console.log("a host is running already");
    process.exit(0);
  }
  mkdirSync(paths.data(), { recursive: true });
  // What hosts before 1.20 kept: their Chromium profile (as Electron), Traefik's configuration.
  for (const old of ["host-profile", "gateway"])
    rmSync(join(home(), old), { recursive: true, force: true });
  let settings = await loadSettings(paths.settings(), paths.backups());
  const release = version();
  const ports: Ports = { gateway: Number(settings.LUMINOUS_MONEY_PORT) };
  for (const name of SERVICES.map((service) => service.name)) ports[name] = await freePort();
  const origin = `http://127.0.0.1:${ports.gateway}`;
  const supervisor = new Supervisor(
    SERVICES,
    ports,
    commonEnv(settings, release, origin),
    (name) => paths.logs(`${name}.log`),
    paths.pids()
  );
  const remoteOn = () => settings.LUMINOUS_MONEY_REMOTE_ACCESS === "on";
  await supervisor.enable("remote", remoteOn(), false);
  const remote = <T>(method: string, path: string, body?: unknown, timeoutMs = 15_000) =>
    call<T>(paths.data("remote", "control.sock"), method, path, body, timeoutMs);
  const remoteStatus = async (): Promise<RemoteStatus> => {
    if (!remoteOn()) return { access: "off" };
    try {
      const status = await remote<{
        tunnel: "connecting" | "connected" | "offline";
        error: string | null;
        relay: string;
        watch: { state: string; detail: string | null };
      }>("GET", "/status", undefined, 2000);
      return { access: "on", ...status };
    } catch {
      return { access: "on", tunnel: null, error: null, relay: null, watch: null };
    }
  };
  // A computer waking up (the clock jumped between two ticks): the tunnel at once, not after its
  // back-off.
  let ticked = Date.now();
  const awake = setInterval(() => {
    if (Date.now() - ticked > 30_000) void remote("POST", "/reconnect").catch(() => undefined);
    ticked = Date.now();
  }, 10_000);

  let ready = false;
  let gatewayServer: Server | undefined;
  /** The stack's start, done (or failed). */
  let starting = Promise.resolve();
  let failure: string | null = null;
  let busy: string | null = null;
  /** One backup or restore at a time. */
  let work = Promise.resolve();
  const exclusive = <T>(what: string, task: () => Promise<T>): Promise<T> => {
    const next = work.then(async () => {
      busy = what;
      try {
        return await task();
      } finally {
        busy = null;
      }
    });
    work = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };
  const backupNow = () =>
    exclusive("backing up", () =>
      makeBackup(
        settings.LUMINOUS_MONEY_BACKUP_DIR || paths.backups(),
        Number(settings.LUMINOUS_MONEY_BACKUP_KEEP) || 14,
        release
      )
    );

  const view = () => ({
    updated_at: settingsVersion(paths.settings()),
    values: Object.fromEntries(Object.keys(EDITABLE).map((name) => [name, settings[name] ?? ""])),
  });

  const stop = async () => {
    console.log("stopping");
    clearInterval(daily);
    clearInterval(awake);
    gatewayServer?.close();
    await supervisor.stop();
    closeControl();
    process.exit(0);
  };

  const routes: Routes = {
    "GET /status": async (): Promise<Status> => ({
      version: release,
      origin,
      ready,
      failure,
      busy,
      services: supervisor.states(),
      backup: await lastBackup(),
      setup: setUp(settings),
      home: home(),
      remote: await remoteStatus(),
    }),
    "GET /settings": async () => view(),
    "PATCH /settings": async (body) => {
      const changes = (body.changes ?? {}) as Settings;
      const wrong = problems(changes);
      if (wrong.length > 0) throw new Refusal(422, wrong.join("; "));
      let restart: string[];
      try {
        ({ settings, restart } = change(paths.settings(), String(body.updated_at), changes));
      } catch (error) {
        if (error instanceof StaleSettings) throw new Refusal(409, error.message);
        throw error;
      }
      supervisor.setEnv(commonEnv(settings, release, origin));
      const others = restart.filter((name) => name !== "remote");
      // While the stack starts, those already launched have the settings as they were (Setup's
      // first save, made while it starts): started again once it's up.
      if (others.length > 0) await starting;
      if (ready && others.length > 0) await supervisor.restart(others);
      if (restart.includes("remote")) {
        // Off: stopped. On, or another relay: started afresh with the settings as they are now.
        await supervisor.enable("remote", false, ready);
        if (remoteOn()) await supervisor.enable("remote", true, ready);
      }
      return view();
    },
    "POST /remote": async (body) => {
      const method = String(body.method ?? "");
      const path = String(body.path ?? "");
      if (!REMOTE_CALLS.test(`${method} ${path}`))
        throw new Refusal(422, `not a remote access call: ${method} ${path}`);
      if (!remoteOn()) throw new Refusal(409, "remote access is off");
      const slow = method === "POST" && path === "/pairing";
      try {
        return await remote(method, path, body.body, slow ? 20_000 : 15_000);
      } catch (error) {
        const failed = error as Error & { status?: number };
        throw new Refusal(failed.status ?? 503, failed.message);
      }
    },
    "GET /backups": async () => listBackups(settings.LUMINOUS_MONEY_BACKUP_DIR || paths.backups()),
    "POST /backups": async () => backupNow(),
    "POST /restore": async (body) => {
      const file = String(body.file ?? "");
      if (!file.endsWith(".tar.gz") || !existsSync(file))
        throw new Refusal(422, "choose a backup (luminous-money-….tar.gz)");
      await exclusive("restoring", () =>
        supervisor.whileStopped(async () => {
          await restoreBackup(file, release);
          // Its keys came with it: the services start with them.
          settings = readSettings(paths.settings());
          supervisor.setEnv(commonEnv(settings, release, origin));
        })
      );
      return {};
    },
    "POST /reset-link": async (body) => {
      const email = String(body.email ?? "").trim();
      if (!email) throw new Refusal(422, "whose? (an email)");
      const { stdout } = await run(
        node(),
        ["--disable-warning=ExperimentalWarning", "dist/cli.js", "reset-link", email],
        {
          cwd: paths.stage("services", "auth"),
          env: {
            PATH: process.env.PATH ?? "",
            ...commonEnv(settings, release, origin),
            AUTH_DATA_DIR: paths.data(),
          },
        }
      ).catch((error) => {
        throw new Refusal(
          422,
          String(error.stderr || error.message)
            .trim()
            .split("\n")
            .at(-1)!
        );
      });
      return { link: stdout.trim() };
    },
    "POST /stop": async () => {
      setTimeout(() => void stop(), 50);
      return {};
    },
  };
  let closeControl: () => void;
  try {
    closeControl = await serveControl(paths.socket(), routes);
  } catch (error) {
    // Another host took the socket first: it's that one's.
    console.error(`the control socket is taken (${error}): another host runs`);
    process.exit(0);
  }
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
  console.log(`host ${release} (pid ${process.pid}) at ${paths.socket()}`);

  // Before a new version's first start: a backup of what the last one left.
  const ranFile = paths.data("desktop-version.json");
  const ran = existsSync(ranFile) ? JSON.parse(readFileSync(ranFile, "utf8")).version : null;
  if (ran && ran !== release && existsSync(paths.data("ledger.sqlite"))) {
    console.log(`${ran} → ${release}: backing up first`);
    await exclusive(`backing up before ${release}'s first start`, () =>
      makeBackup(
        settings.LUMINOUS_MONEY_BACKUP_DIR || paths.backups(),
        Number(settings.LUMINOUS_MONEY_BACKUP_KEEP) || 14,
        ran // the version that made the data
      )
    ).catch((error) => console.error(`the backup before the upgrade failed: ${error}`));
  }

  // The gateway, in this process (gateway.ts): the window's way in, and remote access's.
  starting = (async () => {
    mkdirSync(paths.logs(), { recursive: true });
    const file = JSON.parse(readFileSync(paths.stage("gateway", "routes.json"), "utf8"));
    const log = createWriteStream(paths.logs("gateway.log"), { flags: "a" });
    gatewayServer = await startGateway(file as RoutesFile, ports, ports.gateway, log);
    await supervisor.start();
  })()
    .then(() => {
      ready = true;
      writeFileSync(ranFile, JSON.stringify({ version: release }) + "\n");
      console.log(`up at ${origin}/ui/`);
    })
    .catch((error) => {
      failure = error instanceof Error ? error.message : String(error);
      console.error(failure);
    });

  // Daily backups: every 10 minutes, whether the settings' time has passed since the last one.
  const daily = setInterval(async () => {
    if (!ready || busy) return;
    const last = await lastBackup();
    if (!due(settings.LUMINOUS_MONEY_BACKUP_AT ?? "", last ? new Date(last.made_at) : null)) return;
    await backupNow().catch((error) => console.error(`the daily backup failed: ${error}`));
  }, 10 * 60_000);
}
