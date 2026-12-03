/**
 * Watching the relay: what it serves to phones (the loader and the service worker) is what holds
 * their keys, so once a day the endpoint fetches those files and compares them with the hashes
 * published with the relay's release (`relay-web.sha256`). A mismatch is a relay changed for
 * everyone (a breach, a bad deploy); a relay serving other files only to some phones gets past
 * it. It's the cheap part of checking the trust the model asks for, not all of it.
 */
import { createHash } from "node:crypto";

import { relayOrigin } from "./tunnel.js";

export type WatchState = "ok" | "mismatch" | "unverified" | "unknown";

export type WatchView = {
  state: WatchState;
  checked_at: string | null;
  version: string | null;
  detail: string | null;
};

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function get(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "follow" });
  return response;
}

/** `sha256sum`'s format: a hash, two spaces, a path. */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = line.trim().match(/^([0-9a-f]{64})\s+\*?(\S+)$/);
    if (match) sums.set(match[2]!, match[1]!);
  }
  return sums;
}

export async function checkRelay(relay: string, releases: string): Promise<WatchView> {
  const origin = relayOrigin(relay);
  const now = new Date().toISOString();
  const view = (state: WatchState, version: string | null, detail: string | null): WatchView => ({
    state,
    checked_at: now,
    version,
    detail,
  });
  let version: string | null = null;
  try {
    const info = await get(`${origin}/_relay/v1/info`);
    if (!info.ok) return view("unknown", null, `the relay answered ${info.status}`);
    version = String((await info.json()).version ?? "");
    const published = await get(`${releases}/v${version}/relay-web.sha256`);
    if (!published.ok)
      return view("unverified", version, `${version} isn't a published release's relay`);
    const sums = parseSums(await published.text());
    if (sums.size === 0) return view("unverified", version, "the release lists no files");
    for (const [path, expected] of sums) {
      const file = await get(`${origin}${path}`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!file.ok || sha256(bytes) !== expected)
        return view("mismatch", version, `${path} isn't the release's`);
    }
    // The PWA's own registration gets the same worker, with only the instance's version after.
    const worker = sums.has("/relay-sw.js")
      ? new Uint8Array(await (await get(`${origin}/relay-sw.js`)).arrayBuffer())
      : null;
    if (worker) {
      const served = new Uint8Array(await (await get(`${origin}/ui/sw.js`)).arrayBuffer());
      const head = served.subarray(0, worker.byteLength);
      const tail = new TextDecoder().decode(served.subarray(worker.byteLength));
      if (sha256(head) !== sha256(worker) || !/^(\n\/\/ [^\n]*)?\n?$/.test(tail))
        return view("mismatch", version, "/ui/sw.js isn't the release's");
    }
    return view("ok", version, null);
  } catch (error) {
    return view(
      "unknown",
      version,
      `couldn't check: ${error instanceof Error ? error.message : error}`
    );
  }
}
