/**
 * Remote access (docs/milestones/remote-access): the app through a relay, everything sealed to
 * this stack's endpoint by the relay's service worker. The suite pairs through the endpoint's
 * control socket (its data folder is shared with this container), as `luminous-money remote
 * pair` does on a server. The app itself is the same app: these tests use it as any other does.
 */
import { request as http } from "node:http";

import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures.js";

const RELAY = process.env.LUMINOUS_MONEY_RELAY_URL ?? "http://relay:8090";
const CONTROL = process.env.LUMINOUS_MONEY_REMOTE_CONTROL ?? "/remote/control.sock";
const PASSWORD = "correct horse battery staple";

// The relay is plain http on a name other than localhost in the suite's stack, where a browser
// has no service workers (or WebCrypto) unless told the origin is safe; only full Chromium hears.
test.use({
  baseURL: RELAY,
  storageState: { cookies: [], origins: [] },
  launchOptions: {
    channel: "chromium",
    args: [`--unsafely-treat-insecure-origin-as-secure=${RELAY}`],
  },
});
// The endpoint has one pairing at a time.
test.describe.configure({ mode: "serial" });

function control<T>(method: string, path: string, body?: unknown): Promise<T> {
  const text = body === undefined ? "" : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http(
      {
        socketPath: CONTROL,
        method,
        path,
        // A DELETE's body goes unframed unless its length is said.
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(text) },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () =>
          (res.statusCode ?? 500) >= 400
            ? reject(new Error(`${method} ${path}: ${res.statusCode} ${text}`))
            : resolve((text ? JSON.parse(text) : undefined) as T)
        );
      }
    );
    req.on("error", reject);
    req.end(text);
  });
}

type Device = { id: string; name: string; updated_at: string; path: string | null };

async function newCode(): Promise<string> {
  return (await control<{ link: string }>("POST", "/pairing")).link;
}

async function pairWithLink(page: Page, link: string) {
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Paired with your computer" })).toBeVisible();
  // The secret is out of the address bar (and history) at once.
  expect(page.url()).not.toContain("#");
}

async function signUp(page: Page) {
  const email = `remote-${Date.now().toString(36)}@test.local`;
  await page.getByRole("button", { name: "Create an account" }).click();
  const form = page.getByRole("form", { name: "Create an account" });
  await form.getByRole("textbox", { name: "Your name" }).fill("Kael");
  await form.getByRole("textbox", { name: "Email" }).fill(email);
  await form.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await form.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Let's set up your books" })).toBeVisible();
  return email;
}

test("a phone pairs with a code, and the app comes through the relay, sealed", async ({ page }) => {
  // Every request the app makes is answered by the service worker; none reaches the relay plain.
  const plain: string[] = [];
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if ((path.startsWith("/api/") || path.startsWith("/ui/")) && !response.fromServiceWorker())
      plain.push(path);
  });

  await pairWithLink(page, await newCode());
  await page.getByRole("link", { name: "Open Luminous Money" }).click();
  await expect(page).toHaveURL(`${RELAY}/ui/`);

  // Signing up and setting up a book: writes, and the session's cookies (kept by the worker).
  const email = await signUp(page);
  await page.getByRole("textbox", { name: "Name your books" }).fill("Personal");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("combobox", { name: "Account" }).fill("Assets:Bank:Checking");
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("heading", { name: "Personal" })).toBeVisible();

  // Still logged in after a reload: the worker kept the cookies.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Personal" })).toBeVisible();

  // Out, and in again.
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("button", { name: "Log out" })
    .click();
  const login = page.getByRole("form", { name: "Log in" });
  await login.getByRole("textbox", { name: "Email" }).fill(email);
  await login.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await login.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Personal" })).toBeVisible();

  expect(plain).toEqual([]);
  const devices = await control<Device[]>("GET", "/devices");
  // Relayed, or (on this suite's one network) direct once the connector's channel opened.
  expect(devices.at(-1)).toMatchObject({ name: "Chrome on Android" });
  expect(["relayed", "direct"]).toContain(devices.at(-1)!.path);
});

test("the app's own service worker is the relay's, naming the instance's version", async ({
  page,
}) => {
  await pairWithLink(page, await newCode());
  await page.getByRole("link", { name: "Open Luminous Money" }).click();
  await expect(page.getByRole("form", { name: "Log in" })).toBeVisible();
  // The PWA registers /ui/sw.js as always; the relay answers with its own worker.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration("/ui/");
        return registration?.active?.scriptURL ?? null;
      })
    )
    .toBe(`${RELAY}/ui/sw.js`);
  const status = await control<{ instance_id: string; version: string }>("GET", "/status");
  const worker = await (await page.request.get("/ui/sw.js")).text();
  expect(worker).toContain(`// instance ${status.instance_id} ${status.version}`);
});

test("a code works once, and an unpaired browser can pair by pasting the link", async ({
  page,
  browser,
}) => {
  const link = await newCode();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "This browser isn't paired yet" })).toBeVisible();
  await page.getByLabel("Or paste the link it gave you").fill(link);
  await page.getByRole("button", { name: "Pair", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Paired with your computer" })).toBeVisible();

  const other = await browser.newPage();
  await other.goto(link);
  await expect(other.getByText("This code was already used")).toBeVisible();
  await other.close();
});

test("a removed device is told so, and lands on the loader", async ({ page }) => {
  await pairWithLink(page, await newCode());
  await page.getByRole("link", { name: "Open Luminous Money" }).click();
  await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible();

  const device = (await control<Device[]>("GET", "/devices")).at(-1)!;
  await control("DELETE", `/devices/${device.id}`, { updated_at: device.updated_at });
  // The page may hear of it and go to the loader by itself first, which cuts this reload off.
  await page.reload().catch((e: Error) => {
    if (!/ERR_ABORTED/.test(e.message)) throw e;
  });
  await expect(page.getByRole("heading", { name: "This browser isn't paired yet" })).toBeVisible();
});

test("on the same network the app goes direct, and back through the relay when that goes", async ({
  page,
}) => {
  await pairWithLink(page, await newCode());
  await page.getByRole("link", { name: "Open Luminous Money" }).click();
  // The connector (added to the app's page by the service worker) opens a channel by itself.
  await expect
    .poll(async () => (await control<{ direct: { open: number } }>("GET", "/status")).direct.open, {
      timeout: 20_000,
    })
    .toBeGreaterThan(0);

  await signUp(page);
  await page.getByRole("textbox", { name: "Name your books" }).fill("Direct");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("combobox", { name: "Account" }).fill("Assets:Bank:Checking");
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(page.getByRole("heading", { name: "Direct", exact: true })).toBeVisible();
  expect((await control<Device[]>("GET", "/devices")).at(-1)!.path).toBe("direct");

  // The channel goes (the phone left the Wi-Fi): the app carries on through the relay.
  await control("DELETE", "/direct");
  // Within the page (a new page's connector would open a channel again at once).
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Manage books" })
    .click();
  await page.getByRole("textbox", { name: "New book's name" }).fill("After the channel");
  await page.getByRole("button", { name: "Create book" }).click();
  await expect(page.getByRole("heading", { name: "After the channel", exact: true })).toBeVisible();
  expect((await control<Device[]>("GET", "/devices")).at(-1)!.path).toBe("relayed");
});
