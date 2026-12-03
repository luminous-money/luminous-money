import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

// What the modules read from Electron is only used once the app runs.
vi.mock("electron", () => ({ app: {} }));

const { localRoutes } = await import("../src/gateway.js");
const { commonEnv, SERVICES } = await import("../src/services.js");
const { change, loadSettings, problems, readSettings, settingsVersion, setUp, StaleSettings } =
  await import("../src/settings.js");
const { due } = await import("../src/backups.js");

const REPO = join(import.meta.dirname, "../../..");

/** compose.yaml's services, by name (the keys under `services:`). */
function composeServices(): string[] {
  const compose = readFileSync(join(REPO, "compose.yaml"), "utf8");
  const block = compose.slice(compose.indexOf("\nservices:\n"), compose.indexOf("\nvolumes:\n"));
  return [...block.matchAll(/^ {2}([a-z]+):$/gm)].map((match) => match[1]);
}

describe("the desktop runs the server's stack", () => {
  it("runs every service compose.yaml has (the gateway as its own)", () => {
    const desktop = SERVICES.map((service) => service.name);
    const server = composeServices().filter((name) => name !== "traefik");
    expect(server.length).toBeGreaterThan(0);
    expect(desktop.sort()).toEqual(server.sort());
  });

  it("points every route of the released routes.yml at a local service", () => {
    const routes = readFileSync(join(REPO, "deploy/gateway/routes.yml"), "utf8");
    const ports = Object.fromEntries(SERVICES.map((service, i) => [service.name, 41000 + i]));
    const local = localRoutes(routes, ports);
    expect(local).not.toMatch(/http:\/\/(?!127\.0\.0\.1)[a-z]+:\d+/);
    expect(local).toContain(`http://127.0.0.1:${ports.auth}/api/auth/v1/verify`);
  });

  it("refuses routes naming a service it doesn't run", () => {
    expect(() => localRoutes("url: http://lu:3000", { auth: 1 })).toThrow(/lu:3000/);
  });
});

describe("settings", () => {
  const fresh = () => join(mkdtempSync(join(tmpdir(), "lm-desktop-")), ".env");

  it("fills in first run's keys, port and private mode once, kept to its owner", async () => {
    const file = fresh();
    const first = await loadSettings(file, "/backups");
    expect(first.SIMPLEFIN_ENCRYPTION_KEY).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(first.AI_ENCRYPTION_KEY).not.toBe(first.SIMPLEFIN_ENCRYPTION_KEY);
    expect(Number(first.LUMINOUS_MONEY_PORT)).toBeGreaterThan(0);
    expect(first.LUMINOUS_MONEY_SERVICE_MODE).toBe("private");
    expect(first.LUMINOUS_MONEY_BACKUP_DIR).toBe("/backups");
    expect(setUp(first)).toBe(false);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await loadSettings(file, "/elsewhere")).toEqual(first);
    expect(readSettings(file)).toEqual(first);
  });

  it("takes a change made against what's there, and names the services that read it", async () => {
    const file = fresh();
    await loadSettings(file, "/backups");
    const seen = settingsVersion(file);
    const { settings, restart } = change(file, seen, {
      LUMINOUS_MONEY_ALLOWED_EMAILS: "kael@example.test,jess@example.test",
      LUMINOUS_MONEY_ADMINS: "kael@example.test",
      LUMINOUS_MONEY_BACKUP_KEEP: "7",
    });
    expect(restart.sort()).toEqual(["app", "auth"]);
    expect(setUp(settings)).toBe(true);
    expect(readSettings(file).LUMINOUS_MONEY_BACKUP_KEEP).toBe("7");
  });

  it("refuses a change made against settings that have changed since", async () => {
    const file = fresh();
    await loadSettings(file, "/backups");
    const seen = settingsVersion(file);
    await new Promise((resolve) => setTimeout(resolve, 20));
    change(file, seen, { LUMINOUS_MONEY_BACKUP_KEEP: "3" });
    expect(() => change(file, seen, { LUMINOUS_MONEY_BACKUP_KEEP: "5" })).toThrow(StaleSettings);
  });

  it("says what's wrong with a change", () => {
    expect(problems({ SIMPLEFIN_ENCRYPTION_KEY: "x" })).toEqual([
      "SIMPLEFIN_ENCRYPTION_KEY can't be changed here",
    ]);
    expect(problems({ LUMINOUS_MONEY_ALLOWED_EMAILS: "kael@example.test,not an email" })).toEqual([
      "not an email isn't an email address",
    ]);
    expect(problems({ LUMINOUS_MONEY_BACKUP_AT: "25:00" })).toHaveLength(1);
    expect(problems({ LUMINOUS_MONEY_BACKUP_AT: "" })).toEqual([]);
    expect(problems({ LUMINOUS_MONEY_BACKUP_KEEP: "0" })).toHaveLength(1);
  });

  it("gives the services the desktop's own: loopback, its address, the allowed confirmed", () => {
    const env = commonEnv(
      { LUMINOUS_MONEY_ALLOWED_EMAILS: "a@example.test", LUMINOUS_MONEY_BACKUP_DIR: "/b" },
      "1.2.3",
      "http://127.0.0.1:4000"
    );
    expect(env).toMatchObject({
      HOST: "127.0.0.1",
      LUMINOUS_MONEY_DEPLOYMENT: "desktop",
      LUMINOUS_MONEY_PUBLIC_URL: "http://127.0.0.1:4000",
      LUMINOUS_MONEY_CONFIRMED_EMAILS: "a@example.test",
      LUMINOUS_MONEY_VERSION: "1.2.3",
    });
    expect(env).not.toHaveProperty("LUMINOUS_MONEY_BACKUP_DIR");
  });
});

describe("daily backups", () => {
  const at = (iso: string) => new Date(iso);

  it("are due once the time has passed since the last one, catching up on a missed one", () => {
    const now = at("2026-12-01T10:00:00");
    expect(due("03:00", null, now)).toBe(true);
    expect(due("03:00", at("2026-12-01T03:05:00"), now)).toBe(false);
    expect(due("03:00", at("2026-11-30T03:05:00"), now)).toBe(true);
    // Before today's time, yesterday's is the one that counts.
    expect(due("23:00", at("2026-11-30T23:01:00"), now)).toBe(false);
    expect(due("23:00", at("2026-11-30T22:00:00"), now)).toBe(true);
    expect(due("", null, now)).toBe(false);
  });
});

describe("the host", () => {
  it("imports nothing of Electron's: it runs as plain Node", () => {
    // Its modules, from its entry, by their relative imports.
    const src = join(import.meta.dirname, "../src");
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = readFileSync(join(src, file), "utf8");
      expect(text, file).not.toMatch(/from "electron"/);
      for (const [, next] of text.matchAll(/from "\.\/([\w-]+)\.js"/g)) visit(`${next}.ts`);
    };
    visit("host-main.ts");
    expect([...seen]).toContain("supervisor.ts");
  });
});
