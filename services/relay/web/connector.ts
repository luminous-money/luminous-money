/**
 * The connector: a WebRTC data channel from a page of the app straight to its instance, when the
 * phone can reach it (the same Wi-Fi, or a path through both routers). A service worker can't
 * hold one, so the relay's service worker adds this script to the app's HTML as it passes, and
 * sends requests through whichever page holds the channel. docs/milestones/remote-access/PLAN.md,
 * "Two paths".
 *
 * - **One page holds it** (a Web Lock); the others wait, and take over when it goes.
 * - **Set up through the service worker:** the offer and the answer go as a sealed request
 *   (`/_remote/direct`) through the relay, so its fingerprints can't be swapped in between.
 * - **Requests** come from the service worker on a `MessagePort`: each is acknowledged at once
 *   (so the worker knows this page is alive), written to a stream on the channel (mux.ts), and
 *   its answer passed back as it comes.
 * - **Lost** (left the Wi-Fi, the page hidden too long): it says so, and the worker sends
 *   requests through the relay again. It tries again when the network changes, when the page is
 *   shown, and every minute, backing off to five after failures.
 *
 * It changes nothing on the page, and any failure leaves the app relayed.
 */
import { Mux } from "@luminous-money/remote-protocol";

type Ask = { type: "direct-offer"; sdp: string };

const RETRY_MS = 60_000;
const MAX_RETRY_MS = 5 * 60_000;

let pc: RTCPeerConnection | null = null;
let channel: RTCDataChannel | null = null;
let mux: Mux | null = null;
let port: MessagePort | null = null;
let connecting = false;
let failures = 0;
let retry: ReturnType<typeof setTimeout> | undefined;

const worker = () => navigator.serviceWorker.controller;

/** Ask the service worker something, and wait for its answer. */
function ask(message: Ask): Promise<{ sdp?: string; type?: RTCSdpType; error?: string }> {
  return new Promise((resolve) => {
    const reply = new MessageChannel();
    const timer = setTimeout(() => resolve({ error: "no answer" }), 20_000);
    reply.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data);
    };
    worker()?.postMessage(message, [reply.port2]);
  });
}

function gathered(connection: RTCPeerConnection, ms: number): Promise<void> {
  if (connection.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    connection.addEventListener("icegatheringstatechange", () => {
      if (connection.iceGatheringState === "complete") {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

/** Tell the service worker the channel is there, with a port for its requests. */
function announce(): void {
  if (!mux || !channel || channel.readyState !== "open") return;
  port?.close();
  const ports = new MessageChannel();
  port = ports.port1;
  port.onmessage = (event) => void carry(event.data as { id: number; bytes: ArrayBuffer });
  worker()?.postMessage({ type: "direct-ready" }, [ports.port2]);
}

/** One request from the service worker: down a stream on the channel, its answer back. */
async function carry({ id, bytes }: { id: number; bytes: ArrayBuffer }): Promise<void> {
  const reply = port;
  if (!reply) return;
  if (!mux || !channel || channel.readyState !== "open")
    return reply.postMessage({ id, error: "down" });
  reply.postMessage({ id, got: true });
  try {
    const stream = mux.open({});
    const writer = stream.writable.getWriter();
    await writer.write(new Uint8Array(bytes));
    await writer.close();
    const reader = stream.readable.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = value.slice().buffer;
      reply.postMessage({ id, chunk }, [chunk]);
    }
    reply.postMessage({ id, end: true });
  } catch (error) {
    reply.postMessage({ id, error: String(error) });
  }
}

function down(): void {
  const was = !!channel;
  mux?.close();
  try {
    channel?.close();
  } catch {}
  pc?.close();
  pc = null;
  channel = null;
  mux = null;
  port?.close();
  port = null;
  if (was) worker()?.postMessage({ type: "direct-down" });
}

function later(): void {
  clearTimeout(retry);
  const wait = Math.min(RETRY_MS * 2 ** Math.min(failures, 3), MAX_RETRY_MS);
  retry = setTimeout(() => void connect(), wait);
}

async function connect(): Promise<void> {
  if (connecting || channel || document.visibilityState === "hidden" || !worker()) return;
  connecting = true;
  try {
    const info = (await fetch("/_relay/v1/info")
      .then((response) => response.json())
      .catch(() => null)) as { stun?: { port: number } | null } | null;
    const iceServers = info?.stun ? [{ urls: `stun:${location.hostname}:${info.stun.port}` }] : [];
    const connection = new RTCPeerConnection({ iceServers });
    const opened = connection.createDataChannel("lm-remote");
    opened.binaryType = "arraybuffer";
    await connection.setLocalDescription(await connection.createOffer());
    await gathered(connection, 2_000);
    const answer = await ask({ type: "direct-offer", sdp: connection.localDescription!.sdp });
    if (!answer.sdp) throw new Error(answer.error ?? "no answer");
    await connection.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no direct path")), 10_000);
      opened.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      connection.addEventListener("connectionstatechange", () => {
        if (connection.connectionState === "failed") reject(new Error("no direct path"));
      });
    });
    pc = connection;
    channel = opened;
    mux = new Mux((frame) => opened.send(frame as Uint8Array<ArrayBuffer>));
    opened.onmessage = (event) => mux?.receive(new Uint8Array(event.data as ArrayBuffer));
    opened.onclose = () => {
      down();
      later();
    };
    connection.addEventListener("iceconnectionstatechange", () => {
      if (["disconnected", "failed", "closed"].includes(connection.iceConnectionState)) {
        down();
        later();
      }
    });
    failures = 0;
    announce();
  } catch {
    failures++;
    down();
    later();
  } finally {
    connecting = false;
  }
}

function start(): void {
  navigator.serviceWorker.addEventListener("message", (event) => {
    // A restarted service worker has forgotten the channel: say it again.
    if ((event.data as { type?: string } | null)?.type === "direct-hello") announce();
  });
  const now = () => {
    failures = 0;
    clearTimeout(retry);
    void connect();
  };
  addEventListener("online", now);
  (navigator as { connection?: EventTarget }).connection?.addEventListener("change", () => {
    down();
    now();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !channel) now();
  });
  addEventListener("pagehide", down);
  void connect();
}

// One page holds the channel; the others wait their turn (and get it when that page goes).
if ("serviceWorker" in navigator && "RTCPeerConnection" in window && navigator.locks)
  void navigator.serviceWorker.ready.then(() =>
    navigator.locks.request("lm-remote-direct", () => {
      start();
      return new Promise(() => undefined);
    })
  );
