/**
 * `remote`'s command line, on a server: `luminous-money remote pair|devices|rename|remove|status|
 * identity` runs it in the container (`docker compose exec remote node dist/cli.js …`). It
 * talks to the endpoint's control socket, as the desktop's Settings do.
 */
import { request } from "node:http";
import { join } from "node:path";

import QRCode from "qrcode";

import { config } from "./config.js";
import type { DeviceView } from "./devices.js";
import type { Status } from "./endpoint.js";
import type { PairingView } from "./pairing.js";

const socket = join(config.dataDir, "control.sock");

class Refused extends Error {}

function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const sent = body === undefined ? "" : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: socket,
        method,
        path,
        // A DELETE's body goes unframed unless its length is said.
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(sent) },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          const value = text ? JSON.parse(text) : undefined;
          if ((res.statusCode ?? 500) >= 400) reject(new Refused(value?.detail ?? text));
          else resolve(value as T);
        });
      }
    );
    req.on("error", () =>
      reject(new Refused("remote access isn't running here (luminous-money remote on)"))
    );
    req.end(sent);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

async function status(): Promise<void> {
  const s = await call<Status>("GET", "/status");
  console.log(`Relay:     ${s.relay}`);
  console.log(`Tunnel:    ${s.tunnel}${s.error ? ` (${s.error})` : ""}`);
  console.log(`Instance:  ${s.instance_id}`);
  console.log(`Devices:   ${s.devices}`);
  console.log(
    `Direct:    ${s.direct ? `on, UDP ${s.direct.port} (${s.direct.open} open now)` : "off (relayed only)"}`
  );
  const watch = {
    ok: "its files are its release's",
    mismatch: `WARNING: ${s.watch.detail}. It may be able to read remote traffic: turn remote access off, or use another relay.`,
    unverified: `unverified (${s.watch.detail})`,
    unknown: s.watch.detail ?? "not checked yet",
  }[s.watch.state];
  console.log(`The relay: ${watch}`);
}

async function devices(): Promise<void> {
  const list = await call<DeviceView[]>("GET", "/devices");
  if (list.length === 0) return console.log("No paired devices (luminous-money remote pair).");
  for (const d of list)
    console.log(
      `${d.id}  ${d.name.padEnd(24)} ${(d.path ?? "not connected").padEnd(14)} used ${when(d.last_used_at)}${d.device !== d.name ? `  (${d.device})` : ""}`
    );
}

async function pair(name: string | undefined): Promise<void> {
  let view = await call<PairingView>("POST", "/pairing");
  console.log(await QRCode.toString(view.link!, { type: "terminal", small: true }));
  console.log(`Scan this with your phone's camera, or open this link on it:\n\n  ${view.link}\n`);
  console.log(
    `Anyone with this code or link can pair a device until ${new Date(view.expires_at).toLocaleTimeString()}.`
  );
  const cancel = () => {
    void call("DELETE", "/pairing").finally(() => process.exit(130));
  };
  process.on("SIGINT", cancel);
  while (view.status === "waiting") {
    await sleep(1000);
    view = await call<PairingView>("GET", "/pairing");
  }
  process.off("SIGINT", cancel);
  if (view.status === "paired" && view.device) {
    let device = view.device;
    if (name)
      device = await call<DeviceView>("PATCH", `/devices/${device.id}`, {
        name,
        updated_at: device.updated_at,
      });
    console.log(
      `Paired: ${device.name}${device.device !== device.name ? ` (${device.device})` : ""}`
    );
    return;
  }
  throw new Refused(
    view.status === "wrong_code"
      ? "A device tried to pair with the wrong code: make a new one."
      : "The code ended before a device used it: make a new one."
  );
}

async function main(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  const flag = (name: string) => {
    const at = rest.indexOf(name);
    return at >= 0 ? rest[at + 1] : undefined;
  };
  switch (command) {
    case "status":
      return status();
    case "pair":
      return pair(flag("--name"));
    case "devices":
      return devices();
    case "rename": {
      const [id, ...words] = rest;
      if (!id || words.length === 0) throw new Refused("rename ID NAME");
      const device = (await call<DeviceView[]>("GET", "/devices")).find((d) => d.id === id);
      if (!device) throw new Refused(`no device ${id} (luminous-money remote devices)`);
      await call("PATCH", `/devices/${id}`, {
        name: words.join(" "),
        updated_at: device.updated_at,
      });
      return console.log(`Renamed: ${words.join(" ")}`);
    }
    case "remove": {
      const [id] = rest;
      if (!id) throw new Refused("remove ID (or --all)");
      if (id === "--all") {
        await call("DELETE", "/devices");
        return console.log("Every device removed: each must pair again.");
      }
      await call("DELETE", `/devices/${id}`);
      return console.log("Removed: its next request is refused.");
    }
    case "identity":
      if (!rest.includes("--new")) throw new Refused("identity --new (every device pairs again)");
      await call("POST", "/identity");
      return console.log("A new identity: every device must pair again.");
    default:
      throw new Refused(
        "remote's commands: status | pair [--name NAME] | devices | rename ID NAME | remove ID|--all | identity --new"
      );
  }
}

main(process.argv.slice(2)).then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Refused ? error.message : error);
    process.exit(1);
  }
);
