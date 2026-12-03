/**
 * The stack's services, as the desktop runs them: one entry each, as compose.yaml has one each.
 * The supervisor knows nothing service-specific; a new service (Lu's) is a new entry here.
 *
 * Each service gets a port chosen at start, on this computer's loopback, and finds the others
 * through the same variables compose.yaml's services do (LEDGER_URL and the rest), pointed at
 * those ports. Every service shares the one data folder, as they share the data volume.
 */
import { nodeRuntime, paths, python } from "./paths.js";
import type { Settings } from "./settings.js";

export type Ports = Record<string, number>;

export interface Service {
  name: string;
  /** The program and its arguments. */
  command: (ports: Ports) => {
    command: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
  };
  /** Its health, answered once it's ready. */
  health: (ports: Ports) => string;
  /** Run only when turned on (remote access), not with the rest. */
  optional?: boolean;
}

const local = (port: number) => `http://127.0.0.1:${port}`;

/** The URLs every service is found at, by the names compose.yaml's services read. */
const neighbours = (ports: Ports) => ({
  LEDGER_URL: local(ports.ledger),
  AUTH_URL: local(ports.auth),
  APP_URL: local(ports.app),
  AI_URL: local(ports.ai),
  SHOPS_URL: local(ports.shops),
  LU_URL: local(ports.lu),
  GATEWAY_URL: local(ports.gatewayPing),
});

function nodeService(name: string, entry: string, dataVariable?: string): Service {
  return {
    name,
    command: (ports) => {
      const runtime = nodeRuntime();
      return {
        command: runtime.command,
        args: ["--disable-warning=ExperimentalWarning", entry],
        // Its .env/<APP_ENV> is read from here; the environment overrides it.
        cwd: paths.stage("services", name),
        env: {
          ...runtime.env,
          ...neighbours(ports),
          PORT: String(ports[name]),
          ...(dataVariable ? { [dataVariable]: paths.data() } : {}),
        },
      };
    },
    health: (ports) => `${local(ports[name])}/health`,
  };
}

function pythonService(name: string, module: string, env: () => Record<string, string>): Service {
  return {
    name,
    command: (ports) => ({
      command: python(),
      args: [
        "-m",
        "uvicorn",
        module,
        "--factory",
        "--host",
        "127.0.0.1",
        "--port",
        String(ports[name]),
      ],
      cwd: paths.stage("python", name),
      env: {
        ...neighbours(ports),
        PYTHONPATH: paths.stage("python", name),
        PYTHONNOUSERSITE: "1",
        // The app's files are read-only (and already compiled).
        PYTHONDONTWRITEBYTECODE: "1",
        ...env(),
      },
    }),
    health: (ports) => `${local(ports[name])}/health`,
  };
}

/**
 * Remote access's endpoint (docs/milestones/remote-access): run only while it's on, keeping its
 * key and paired devices in data/remote, and sending what it opens to the gateway's kept port,
 * the window's own way in.
 */
const remote: Service = {
  name: "remote",
  optional: true,
  command: (ports) => {
    const runtime = nodeRuntime();
    return {
      command: runtime.command,
      args: ["--disable-warning=ExperimentalWarning", "dist/main.js"],
      cwd: paths.stage("services", "remote"),
      env: {
        ...runtime.env,
        PORT: String(ports.remote),
        REMOTE_DATA_DIR: paths.data("remote"),
        LUMINOUS_MONEY_REMOTE_GATEWAY: local(ports.gateway),
      },
    };
  },
  health: (ports) => `${local(ports.remote)}/health`,
};

export const SERVICES: Service[] = [
  pythonService("ledger", "ledger.api:from_env", () => ({ LEDGER_DATA_DIR: paths.data() })),
  pythonService("shops", "shops.api:from_env", () => ({
    SHOPS_DATA_DIR: paths.data(),
    PLAYWRIGHT_BROWSERS_PATH: paths.browsers(),
  })),
  nodeService("auth", "dist/main.js", "AUTH_DATA_DIR"),
  nodeService("app", "dist/server/main.js", "APP_DATA_DIR"),
  nodeService("ai", "dist/main.js", "AI_DATA_DIR"),
  nodeService("mcp", "dist/main.js"),
  nodeService("lu", "dist/main.js", "LU_DATA_DIR"),
  remote,
];

/**
 * What every service's environment has: production's defaults, the release, the settings, and
 * what a desktop is:
 *
 * - every service on this computer's loopback only (`HOST`);
 * - `LUMINOUS_MONEY_DEPLOYMENT=desktop`, so the system page gives the desktop's advice;
 * - its address (`LUMINOUS_MONEY_PUBLIC_URL`: the links auth makes, a password reset's);
 * - the allowed emails confirmed (`LUMINOUS_MONEY_CONFIRMED_EMAILS`): a desktop has no email to
 *   confirm them by, and whoever set it up named them.
 */
export function commonEnv(
  settings: Settings,
  version: string,
  origin: string
): Record<string, string> {
  const own = Object.fromEntries(
    Object.entries(settings).filter(([name]) => !name.startsWith("LUMINOUS_MONEY_BACKUP_"))
  );
  return {
    APP_ENV: "production",
    NODE_ENV: "production",
    LUMINOUS_MONEY_VERSION: version,
    ...own,
    HOST: "127.0.0.1",
    LUMINOUS_MONEY_DEPLOYMENT: "desktop",
    LUMINOUS_MONEY_PUBLIC_URL: origin,
    LUMINOUS_MONEY_CONFIRMED_EMAILS: settings.LUMINOUS_MONEY_ALLOWED_EMAILS ?? "",
  };
}
