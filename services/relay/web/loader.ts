/**
 * The loader: what the relay serves for any page its service worker doesn't answer.
 *
 * - **Pairing** (`/pair/<id>#<secret>`, the QR code's link): reads the secret from the fragment
 *   (which no browser sends to a server), takes it out of the address bar, makes this device's
 *   key with the instance, keeps it (non-extractable) and opens the app.
 * - **Paired, but the service worker isn't in control** (a hard reload, an installed app's first
 *   open): waits for it, then reloads, so the app comes through it.
 * - **Not paired:** says how to get a code, with Scan (the camera) and Paste link, so an
 *   installed app that opens unpaired can pair from inside itself.
 */
import jsQR from "jsqr";

import { fromB64url, importRoot, makeClaim, type Answer } from "@luminous-money/remote-protocol";

import { get, remove, set } from "./store.js";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const SECTIONS = ["working", "paired", "unpaired", "failed"] as const;

function show(section: (typeof SECTIONS)[number], text?: string): void {
  for (const id of SECTIONS) $(id).hidden = id !== section;
  if (section === "working" && text) $("working-text").textContent = text;
  if (section === "failed") $("failed-text").textContent = text ?? "Something went wrong.";
}

/** "Chrome on Android", as the device is named until it's given a name. */
function describeDevice(): string {
  const ua = navigator.userAgent;
  const browser = /SamsungBrowser/.test(ua)
    ? "Samsung Internet"
    : /Edg\//.test(ua)
      ? "Edge"
      : /Firefox|FxiOS/.test(ua)
        ? "Firefox"
        : /Chrome|CriOS/.test(ua)
          ? "Chrome"
          : /Safari/.test(ua)
            ? "Safari"
            : "A browser";
  const system = /Android/.test(ua)
    ? "Android"
    : /iPhone/.test(ua)
      ? "iPhone"
      : /iPad/.test(ua)
        ? "iPad"
        : /Macintosh/.test(ua)
          ? "a Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : /Linux/.test(ua)
              ? "Linux"
              : "";
  return system ? `${browser} on ${system}` : browser;
}

async function worker(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/relay-sw.js", { scope: "/" });
  return navigator.serviceWorker.ready;
}

async function pair(pairingId: string, secret: string): Promise<void> {
  show("working", "Pairing…");
  try {
    const registration = await worker();
    const { claim, finish } = await makeClaim(pairingId, fromB64url(secret), describeDevice());
    const response = await fetch(`/_relay/v1/pairings/${encodeURIComponent(pairingId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(claim),
    });
    const said = (await response.json().catch(() => ({}))) as {
      answer?: Answer;
      detail?: string;
    };
    if (!response.ok || !said.answer)
      return show("failed", said.detail ?? `The relay answered ${response.status}.`);
    const raw = await finish(said.answer);
    const root = await importRoot(raw);
    raw.fill(0);
    await set("pairing", {
      instance_id: said.answer.instance_id,
      device_id: said.answer.device_id,
      root,
      paired_at: new Date().toISOString(),
    });
    await remove("jar");
    // Names the paired instance to the relay, so /ui/sw.js can say when it's upgraded. Not a
    // secret: the relay sees the instance's ID on every request anyway.
    document.cookie =
      `lm_instance=${said.answer.instance_id}; Path=/; Max-Age=34560000; SameSite=Strict` +
      (location.protocol === "https:" ? "; Secure" : "");
    for (const target of [navigator.serviceWorker.controller, registration.active])
      target?.postMessage({ type: "pairing-changed" });
    show("paired");
  } catch (error) {
    show(
      "failed",
      error instanceof Error && error.name === "PairingRefused"
        ? "That answer didn't come from your computer: make a new code and try again."
        : `Couldn't pair: ${error instanceof Error ? error.message : error}`
    );
  }
}

/** A pairing link (scanned or pasted), for this relay. */
function pairFrom(text: string): void {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return show("failed", "That isn't a link.");
  }
  const match = url.pathname.match(/^\/pair\/([A-Za-z0-9_-]+)$/);
  if (url.origin !== location.origin || !match || url.hash.length < 2)
    return show("failed", "That isn't a pairing link for this relay.");
  void pair(match[1]!, url.hash.slice(1));
}

let stream: MediaStream | null = null;

function stopCamera(): void {
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  $("camera").hidden = true;
}

async function scan(): Promise<void> {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false,
    });
  } catch {
    return show("failed", "Couldn't open the camera: paste the link instead.");
  }
  const video = $<HTMLVideoElement>("video");
  video.srcObject = stream;
  $("camera").hidden = false;
  await video.play();
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const look = () => {
    if (!stream) return;
    if (video.videoWidth > 0) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      context.drawImage(video, 0, 0);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(image.data, image.width, image.height);
      if (code?.data) {
        stopCamera();
        return pairFrom(code.data);
      }
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

async function about(): Promise<void> {
  const info = (await fetch("/_relay/v1/info")
    .then((response) => response.json())
    .catch(() => null)) as { version?: string; abuse_contact?: string | null } | null;
  if (!info) return;
  $("about").textContent =
    `Version ${info.version}.` + (info.abuse_contact ? ` Abuse: ${info.abuse_contact}.` : "");
}

async function main(): Promise<void> {
  $("scan").addEventListener("click", () => void scan());
  $("stop").addEventListener("click", stopCamera);
  $("again").addEventListener("click", () => {
    history.replaceState(null, "", "/");
    show("unpaired");
  });
  $("paste").addEventListener("submit", (event) => {
    event.preventDefault();
    pairFrom($<HTMLInputElement>("link").value);
  });
  void about();

  if (!("serviceWorker" in navigator) || !globalThis.crypto?.subtle)
    return show(
      "failed",
      "This browser can't use Luminous Money through a relay: it needs a recent browser, over HTTPS."
    );

  const link = location.pathname.match(/^\/pair\/([A-Za-z0-9_-]+)$/);
  if (link && location.hash.length > 1) {
    const secret = location.hash.slice(1);
    // Out of the address bar (and so out of history) at once.
    history.replaceState(null, "", location.pathname);
    return pair(link[1]!, secret);
  }

  if (await get("pairing")) {
    // Paired, but this page didn't come through the service worker: once it's in control,
    // load the app through it (twice at most, so a broken worker can't loop).
    const tries = Number(sessionStorage.getItem("lm-relay-tries") ?? 0);
    if (tries < 2) {
      sessionStorage.setItem("lm-relay-tries", String(tries + 1));
      show("working", "Opening Luminous Money…");
      await worker();
      const target = location.pathname.startsWith("/ui/") ? location.href : "/ui/";
      if (navigator.serviceWorker.controller) return location.replace(target);
      navigator.serviceWorker.addEventListener("controllerchange", () => location.replace(target));
      return;
    }
    sessionStorage.removeItem("lm-relay-tries");
    return show("paired");
  }
  void worker();
  show("unpaired");
}

void main();
