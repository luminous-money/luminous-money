import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// What the modules read from Electron is only used once the app runs.
vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => "/opt/luminous-money", getPath: () => tmpdir() },
}));

const { SERVICES } = await import("../src/services.js");
const { change, loadSettings, problems } = await import("../src/settings.js");
const { Supervisor } = await import("../src/supervisor.js");
const { freePort } = await import("../src/ports.js");

describe("remote access on the desktop", () => {
  it("runs the endpoint only when it's on, sending what it opens to the gateway's kept port", async () => {
    const remote = SERVICES.find((service) => service.name === "remote")!;
    expect(remote.optional).toBe(true);
    expect(SERVICES.filter((service) => service.optional).map((s) => s.name)).toEqual(["remote"]);
    const { env, cwd } = remote.command({ remote: 4100, gateway: 4000 });
    expect(cwd).toMatch(/stage\/services\/remote$/);
    expect(env).toMatchObject({
      PORT: "4100",
      LUMINOUS_MONEY_REMOTE_GATEWAY: "http://127.0.0.1:4000",
    });
    expect(env.REMOTE_DATA_DIR).toMatch(/data\/remote$/);
  });

  it("takes its two settings, restarting the endpoint, and says what's wrong with them", async () => {
    expect(problems({ LUMINOUS_MONEY_REMOTE_ACCESS: "on" })).toEqual([]);
    expect(problems({ LUMINOUS_MONEY_REMOTE_ACCESS: "yes" })).toEqual([
      "remote access is on or off",
    ]);
    expect(problems({ LUMINOUS_MONEY_REMOTE_RELAY: "" })).toEqual([]);
    expect(problems({ LUMINOUS_MONEY_REMOTE_RELAY: "https://relay.example.com" })).toEqual([]);
    expect(problems({ LUMINOUS_MONEY_REMOTE_RELAY: "relay.example.com" })).toHaveLength(1);
    expect(problems({ LUMINOUS_MONEY_REMOTE_RELAY: "https://relay.example.com/x" })).toHaveLength(
      1
    );

    const dir = mkdtempSync(join(tmpdir(), "desktop-remote-"));
    const file = join(dir, ".env");
    await loadSettings(file, join(dir, "backups"));
    const { statSync } = await import("node:fs");
    const seen = statSync(file).mtime.toISOString();
    const { settings, restart } = change(file, seen, { LUMINOUS_MONEY_REMOTE_ACCESS: "on" });
    expect(settings.LUMINOUS_MONEY_REMOTE_ACCESS).toBe("on");
    expect(restart).toEqual(["remote"]);
  });
});

describe("an optional service", () => {
  let supervisor: InstanceType<typeof Supervisor> | undefined;
  afterEach(async () => {
    await supervisor?.stop();
    supervisor = undefined;
  });

  /** A service that answers its health on its port. */
  const service = (name: string, optional = false) => ({
    name,
    optional,
    command: (ports: Record<string, number>) => ({
      command: process.execPath,
      args: [
        "-e",
        `require("node:http").createServer((q, s) => s.end("ok")).listen(${ports[name]}, "127.0.0.1")`,
      ],
      cwd: tmpdir(),
      env: {},
    }),
    health: (ports: Record<string, number>) => `http://127.0.0.1:${ports[name]}/health`,
  });

  it("runs only while it's turned on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "desktop-supervisor-"));
    const ports = { always: await freePort(), remote: await freePort() };
    supervisor = new Supervisor(
      [service("always"), service("remote", true)],
      ports,
      {},
      (name) => join(dir, `${name}.log`),
      join(dir, "pids.json")
    );
    await supervisor.enable("remote", false, false);
    await supervisor.start(20_000);
    expect(supervisor.states()).toEqual({ always: "up", remote: "stopped" });

    await supervisor.enable("remote", true, true, 20_000);
    expect(supervisor.states()).toEqual({ always: "up", remote: "up" });

    await supervisor.enable("remote", false, true);
    expect(supervisor.states()).toEqual({ always: "up", remote: "stopped" });
  });
});
