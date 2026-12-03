/**
 * The app: the window on the PWA, the tray, and Settings and first run's Setup. It runs nothing of
 * the stack itself: the host does (host.ts), and the app finds it, or starts it, on its control
 * socket. Closing the window leaves everything running in the tray; Stop Luminous Money stops the
 * host and quits. `--settings` opens Settings (at start, or in the copy already running).
 */
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  session,
  shell,
  Tray,
  type MenuItemConstructorOptions,
} from "electron";
import { spawn } from "node:child_process";
import { join } from "node:path";

import {
  ensureHost,
  host,
  latestRelease,
  launcher,
  newer,
  openedAtLogin,
  setStartsAtLogin,
  startsAtLogin,
  status,
  type Release,
} from "./client.js";
import type { Status } from "./host.js";
import { home, paths, version } from "./paths.js";

const NAME = "Luminous Money";

let window: BrowserWindow | undefined;
let settingsWindow: BrowserWindow | undefined;
let tray: Tray | undefined;
let current: Status | null = null;
let problem: string | null = null;
let release: Release | null = null;
let quitting = false;
/** The window was asked for (not a start at login): open it once the stack is ready. */
let wanted = false;

const icon = (size: number) =>
  nativeImage
    .createFromPath(paths.stage("icons", "icon-192.png"))
    .resize({ width: size, height: size });

/** A page of our own, while the stack starts or when it couldn't. */
const page = (title: string, body: string) =>
  "data:text/html;charset=utf-8," +
  encodeURIComponent(`<!doctype html><title>${NAME}</title>
<body style="font-family: system-ui, sans-serif; display: grid; place-items: center; height: 90vh;
  color: #444; background: #faf9f7"><div style="max-width: 32em; text-align: center">
<h2 style="font-weight: 500">${title}</h2><p>${body}</p></div></body>`);

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** What the window should show now: the PWA once the stack is ready, else why not. */
function windowPage(): string {
  if (current?.ready && !current.busy) return `${current.origin}/ui/`;
  if (current?.failure)
    return page(
      "Luminous Money couldn't start",
      `${escape(current.failure)}. The logs folder (in the tray's Settings) says why.`
    );
  if (problem) return page("Luminous Money couldn't start", escape(problem));
  const doing = current?.busy ? `${current.busy[0]!.toUpperCase()}${current.busy.slice(1)}…` : "";
  return page("Starting Luminous Money…", doing || "Your books will open in a moment.");
}

function showWindow(): void {
  wanted = true;
  if (current && !current.setup) return showSettings("setup");
  if (window && !window.isDestroyed()) {
    window.show();
    window.focus();
    return;
  }
  window = new BrowserWindow({
    width: 1280,
    height: 860,
    title: NAME,
    icon: icon(256),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.removeMenu();
  const origin = () => current?.origin ?? "\0";
  // The PWA's own windows (an attachment) stay in the app; anything else goes to the browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(origin())) return { action: "allow" };
    void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith(origin()) || url.startsWith("data:")) return;
    event.preventDefault();
    void shell.openExternal(url);
  });
  // Closing hides it: the books keep running.
  window.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    window?.hide();
  });
  void window.loadURL(windowPage());
}

/** Settings, or first run's Setup: a page of the app's own, talking to the host (preload.cts). */
function showSettings(mode: "settings" | "setup" = "settings"): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 720,
    height: 760,
    title: mode === "setup" ? `Set up ${NAME}` : `${NAME} settings`,
    icon: icon(256),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(import.meta.dirname, "preload.cjs"),
    },
  });
  settingsWindow.removeMenu();
  settingsWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
  void settingsWindow.loadFile(join(import.meta.dirname, "ui", "settings.html"), { hash: mode });
}

const MARK: Record<string, string> = { up: "●", starting: "◐", down: "○", stopped: "○" };

let lastMenu = "";
function updateTray(): void {
  if (!tray) return;
  const services = Object.entries(current?.services ?? {});
  const summary = problem
    ? "Not running"
    : !current?.ready
      ? current?.failure
        ? "Couldn't start"
        : "Starting…"
      : current.busy
        ? `${current.busy[0]!.toUpperCase()}${current.busy.slice(1)}…`
        : services.every(([, state]) => state === "up")
          ? "Running"
          : `${services.filter(([, state]) => state !== "up").length} service(s) down`;
  const template: MenuItemConstructorOptions[] = [
    { label: `Open ${NAME}`, click: showWindow },
    { type: "separator" },
    { label: summary, enabled: false },
    ...(current?.remote?.access === "on"
      ? [
          {
            label: `Remote access: ${
              current.remote.tunnel === "connected"
                ? "connected"
                : current.remote.tunnel === null || current.remote.tunnel === "connecting"
                  ? "connecting…"
                  : "offline"
            }`,
            enabled: false,
          },
        ]
      : []),
    {
      label: "Services",
      submenu: services.map(([name, state]) => ({
        label: `${MARK[state] ?? "○"} ${name}: ${state}`,
        enabled: false,
      })),
    },
    ...(release && current && newer(release.version, current.version)
      ? [
          {
            label: `Version ${release.version} is out: download it…`,
            click: () => void shell.openExternal(release!.url),
          },
        ]
      : []),
    { type: "separator" },
    {
      label: "Back up now",
      enabled: !!current?.ready && !current.busy,
      click: () => void backUpNow(),
    },
    { label: "Settings…", click: () => showSettings() },
    { type: "separator" },
    { label: `Stop ${NAME}`, click: () => void stopEverything() },
  ];
  const key = JSON.stringify(template.map((item) => [item.label, item.enabled, item.submenu]));
  tray.setToolTip(`${NAME}: ${summary}`);
  if (key === lastMenu) return;
  lastMenu = key;
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

async function backUpNow(): Promise<void> {
  try {
    const backup = await host<{ name: string }>("POST", "/backups", undefined, 30 * 60_000);
    new Notification({ title: NAME, body: `Backed up: ${backup.name}` }).show();
  } catch (error) {
    dialog.showErrorBox("The backup failed", String((error as Error).message));
  }
}

async function stopEverything(): Promise<void> {
  quitting = true;
  await host("POST", "/stop").catch(() => undefined);
  app.quit();
}

let following = false;

/** Follow the host: its state into the tray, and the window onto the PWA when it's ready. */
async function follow(): Promise<void> {
  // One look at a time: a host starting takes longer than the interval between them.
  if (following) return;
  following = true;
  try {
    await look();
  } finally {
    following = false;
  }
}

async function look(): Promise<void> {
  try {
    const was = windowPage();
    current = await status();
    problem = null;
    // Another version took the host over (a newer one, opened): it's that one's now.
    if (current.version !== version()) {
      quitting = true;
      app.quit();
      return;
    }
    if (!current.setup && wanted && !settingsWindow) showSettings("setup");
    const now = windowPage();
    if (window && !window.isDestroyed() && now !== was) void window.loadURL(now);
  } catch {
    if (quitting) return;
    // Gone (crashed, or stopped from elsewhere): start it again.
    try {
      current = await ensureHost();
    } catch (error) {
      problem = (error as Error).message;
    }
  }
  updateTray();
}

function ipc(): void {
  // The host's API, for Settings and Setup, and only the calls they make.
  const allowed = new Set([
    "GET /status",
    "GET /settings",
    "PATCH /settings",
    "GET /backups",
    "POST /backups",
    "POST /restore",
    "POST /reset-link",
    "POST /remote",
  ]);
  ipcMain.handle("host", async (_event, method: string, path: string, body?: unknown) => {
    if (!allowed.has(`${method} ${path}`)) throw new Error(`not allowed: ${method} ${path}`);
    const slow = path === "/backups" || path === "/restore";
    // A change waits for the services it touches to start again, and for the stack's start.
    const restarts = path === "/settings" && method === "PATCH";
    const timeout = slow ? 30 * 60_000 : restarts ? 5 * 60_000 : 60_000;
    try {
      return { ok: true, value: await host(method, path, body, timeout) };
    } catch (error) {
      const failed = error as Error & { status?: number };
      return { ok: false, status: failed.status ?? 500, detail: failed.message };
    }
  });
  ipcMain.handle("choose-folder", async () => {
    const chosen = await dialog.showOpenDialog({
      properties: ["openDirectory", "createDirectory"],
    });
    return chosen.canceled ? null : chosen.filePaths[0];
  });
  ipcMain.handle("choose-backup", async () => {
    const chosen = await dialog.showOpenDialog({
      properties: ["openFile"],
      filters: [{ name: "Luminous Money backups", extensions: ["gz"] }],
    });
    return chosen.canceled ? null : chosen.filePaths[0];
  });
  ipcMain.handle("starts-at-login", () => startsAtLogin());
  ipcMain.handle("set-starts-at-login", (_event, on: boolean) => setStartsAtLogin(!!on));
  ipcMain.handle("open", (_event, which: string) => {
    const where = { home: home(), logs: paths.logs(), data: paths.data() }[which];
    if (where) void shell.openPath(where);
  });
  ipcMain.handle("app-version", () => version());
  ipcMain.handle("stop", () => stopEverything());
  ipcMain.handle("create-account", async (_event, account: Account) => {
    try {
      return { ok: true, value: await createAccount(account) };
    } catch (error) {
      return { ok: false, detail: (error as Error).message };
    }
  });
  // Setup's done: on to the window, signed in as the one who set it up.
  ipcMain.handle("set-up", async () => {
    current = await status();
    settingsWindow?.close();
    if (window && !window.isDestroyed()) void window.loadURL(windowPage());
    showWindow();
  });
}

type Account = { name: string; email: string; password: string };

/** The stack's origin once it's ready (Setup's account waits for it). */
async function whenReady(timeoutMs = 5 * 60_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const now = await status();
    if (now.ready && !now.busy) return now.origin;
    if (now.failure) throw new Error(`Luminous Money couldn't start: ${now.failure}`);
    if (Date.now() > deadline) throw new Error("Luminous Money is taking too long to start");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/**
 * Run in a page at the stack's origin: sign up, or, the account there already (Setup run again),
 * sign in. What's wrong, or null. Self-contained: it's sent to the page as its source.
 */
async function signUpOrIn(account: Account): Promise<string | null> {
  const post = (path: string, body: object) =>
    fetch(`/api/auth/v1/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const detail = async (response: Response) =>
    ((await response.json().catch(() => ({}))) as { detail?: string }).detail ??
    `the sign-up failed (${response.status})`;
  const signedUp = await post("signup", account);
  if (signedUp.ok) return null;
  const why = await detail(signedUp);
  // auth's EmailTaken
  if (why !== "an account with this email already exists") return why;
  const signedIn = await post("login", { email: account.email, password: account.password });
  return signedIn.ok ? null : await detail(signedIn);
}

/**
 * Setup's admin account, made once the stack is ready, in a hidden page of the window's own
 * session: auth's cookies land where the window will look for them, so it opens signed in.
 */
async function createAccount(account: Account): Promise<void> {
  const origin = await whenReady();
  const page = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  try {
    await page.loadURL(`${origin}/api/auth/v1/config`);
    const wrong: string | null = await page.webContents.executeJavaScript(
      `(${signUpOrIn.toString()})(${JSON.stringify({
        name: String(account.name ?? ""),
        email: String(account.email ?? ""),
        password: String(account.password ?? ""),
      })})`
    );
    if (wrong) throw new Error(wrong);
  } finally {
    page.destroy();
  }
}

/**
 * Another copy was opened. The same version: show the window. Another (a new version installed
 * while this one runs): hand over to it, as it can't start while this one holds the lock; it
 * then takes the host over (client.ts).
 */
function opened(_event: unknown, argv: string[], _cwd: string, data: unknown): void {
  const other = data as { version?: string; launcher?: string[] } | null;
  if (!other?.version || other.version === version() || !other.launcher?.length)
    return argv.includes("--settings") ? showSettings() : showWindow();
  console.log(`version ${other.version} was opened: handing over to it`);
  quitting = true;
  const [command, ...args] = other.launcher;
  spawn(command!, args, { detached: true, stdio: "ignore" }).unref();
  app.quit();
}

export function runApp(): void {
  if (!app.requestSingleInstanceLock({ version: version(), launcher: launcher() })) {
    app.quit();
    return;
  }
  app.on("second-instance", opened);
  app.on("activate", showWindow); // macOS: the Dock icon
  app.on("window-all-closed", () => {}); // keep running in the tray
  app.on("before-quit", () => (quitting = true));

  void app.whenReady().then(async () => {
    // The camera (a receipt's photo) and the clipboard, for the PWA only.
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) =>
      callback(
        !!current &&
          contents.getURL().startsWith(current.origin) &&
          ["media", "clipboard-read", "clipboard-sanitized-write"].includes(permission)
      )
    );
    ipc();
    tray = new Tray(icon(process.platform === "darwin" ? 18 : 22));
    tray.on("click", showWindow);
    updateTray();
    // The host answers within a second or two (its services take longer): then the window, or
    // Setup if no one may sign up yet.
    try {
      current = await ensureHost();
    } catch (error) {
      problem = (error as Error).message;
    }
    if (process.argv.includes("--settings")) showSettings();
    else if (!openedAtLogin()) showWindow();
    await follow();
    setInterval(() => void follow(), 2000);
    // Whether a new version is out: now, and daily.
    const check = () =>
      latestRelease()
        .then((found) => {
          release = found;
          updateTray();
        })
        .catch(() => undefined);
    void check();
    setInterval(check, 24 * 60 * 60_000);
  });
}
