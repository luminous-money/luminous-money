/**
 * Paired devices, in devices.json (mode 600, written whole and atomically): each one's name, its
 * browser, when it was paired and last used, and its key, which is what opens its traffic. Not a
 * table (there's no database here), so no migration helper; a desktop's backup and a server's
 * `luminous-money backup` take the folder along.
 *
 * Edits are versioned, as every edit is: a rename or a removal names the `updated_at` it read,
 * and a stale one is refused.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { b64url, fromB64url, importRoot } from "@luminous-money/remote-protocol";

export type Device = {
  id: string;
  name: string;
  /** What the browser said it is, at pairing ("Chrome on Android"). */
  device: string;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  last_address: string | null;
  /** Its key (raw, base64url). Never shown. */
  root: string;
};

/** A device as shown: no key, and how it's connected now. */
export type DeviceView = Omit<Device, "root"> & { path: "direct" | "relayed" | null };

export class StaleDevice extends Error {
  constructor() {
    super("the device changed since it was read: read it again");
  }
}

export class UnknownDevice extends Error {
  constructor() {
    super("no such device");
  }
}

const USE_EVERY = 60 * 60_000;

export class Devices {
  private devices: Device[] = [];
  private readonly roots = new Map<string, Promise<CryptoKey>>();
  /** How each is connected now, by the endpoint's own account. */
  private readonly paths = new Map<string, { path: "direct" | "relayed"; at: number }>();

  constructor(private readonly file: string) {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      this.devices = Array.isArray(parsed.devices) ? parsed.devices : [];
    }
  }

  static in(dir: string): Devices {
    return new Devices(join(dir, "devices.json"));
  }

  list(): DeviceView[] {
    return this.devices.map(({ root: _root, ...device }) => ({
      ...device,
      path: this.pathOf(device.id),
    }));
  }

  get(id: string): Device | undefined {
    return this.devices.find((device) => device.id === id);
  }

  /** A device's key, for opening its requests and sealing their answers. */
  root(id: string): Promise<CryptoKey> | null {
    const device = this.get(id);
    if (!device) return null;
    let root = this.roots.get(id);
    if (!root) {
      root = importRoot(fromB64url(device.root));
      this.roots.set(id, root);
    }
    return root;
  }

  add(id: string, name: string, device: string, root: Uint8Array): Device {
    const now = new Date().toISOString();
    const added: Device = {
      id,
      name,
      device,
      created_at: now,
      updated_at: now,
      last_used_at: null,
      last_address: null,
      root: b64url(root),
    };
    this.devices.push(added);
    this.save();
    return added;
  }

  rename(id: string, name: string, seen: string): DeviceView {
    const device = this.get(id);
    if (!device) throw new UnknownDevice();
    if (device.updated_at !== seen) throw new StaleDevice();
    device.name = name;
    device.updated_at = new Date().toISOString();
    this.save();
    return this.list().find((view) => view.id === id)!;
  }

  remove(id: string, seen?: string): void {
    const device = this.get(id);
    if (!device) throw new UnknownDevice();
    if (seen !== undefined && device.updated_at !== seen) throw new StaleDevice();
    this.devices = this.devices.filter((kept) => kept.id !== id);
    this.roots.delete(id);
    this.paths.delete(id);
    this.save();
  }

  removeAll(): void {
    this.devices = [];
    this.roots.clear();
    this.paths.clear();
    this.save();
  }

  /** A request came from it: noted (written at most hourly), with its path and address. */
  used(id: string, path: "direct" | "relayed", address: string | null): void {
    const device = this.get(id);
    if (!device) return;
    this.paths.set(id, { path, at: Date.now() });
    const last = device.last_used_at ? Date.parse(device.last_used_at) : 0;
    if (Date.now() - last < USE_EVERY && device.last_address === address) return;
    device.last_used_at = new Date().toISOString();
    device.last_address = address;
    this.save();
  }

  /** How it's connected, as of its last request in the past five minutes. */
  private pathOf(id: string): "direct" | "relayed" | null {
    const seen = this.paths.get(id);
    return seen && Date.now() - seen.at < 5 * 60_000 ? seen.path : null;
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ devices: this.devices }, null, 2) + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }
}
