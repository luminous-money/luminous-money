/**
 * The host (`luminous-money --host`): runs the stack with no window, so the books keep running
 * when the window closes or the app crashes or updates. The app starts it (or finds it running),
 * and talks to it on its control socket (control.ts). One runs at a time: a second finds the
 * socket answering and exits.
 *
 * Before a new version's first start it backs up (the version it last ran is noted in
 * data/desktop-version.json), as `luminous-money upgrade` does. Daily backups run at the
 * settings' time.
 */
import { app } from "electron";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";

import { due, lastBackup, listBackups, makeBackup, restoreBackup } from "./backups.js";
import { call, Refusal, serveControl, type Routes } from "./control.js";
import { gateway } from "./gateway.js";
import { home, nodeRuntime, paths, version } from "./paths.js";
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
};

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
    app.exit(0);
    return;
  }
  mkdirSync(paths.data(), { recursive: true });
  let settings = await loadSettings(paths.settings(), paths.backups());
  const release = version();
  const ports: Ports = { gateway: Number(settings.LUMINOUS_MONEY_PORT) };
  for (const name of [...SERVICES.map((service) => service.name), "gatewayPing"])
    ports[name] = await freePort();
  const origin = `http://127.0.0.1:${ports.gateway}`;
  const supervisor = new Supervisor(
    [...SERVICES, gateway],
    ports,
    commonEnv(settings, release, origin),
    (name) => paths.logs(`${name}.log`),
    paths.pids()
  );

  let ready = false;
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
    await supervisor.stop();
    closeControl();
    app.exit(0);
    // Should Chromium hold it up, it still goes.
    setTimeout(() => process.exit(0), 3000).unref();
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
      if (ready && restart.length > 0) await supervisor.restart(restart);
      return view();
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
      const node = nodeRuntime();
      const { stdout } = await run(
        node.command,
        ["--disable-warning=ExperimentalWarning", "dist/cli.js", "reset-link", email],
        {
          cwd: paths.stage("services", "auth"),
          env: {
            PATH: process.env.PATH ?? "",
            ...node.env,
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
    app.exit(0);
    return;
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

  supervisor
    .start()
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
