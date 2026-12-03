// Settings and first run's Setup (#setup), on the host's API through the app (preload.cts).
// Every save sends back the settings' `updated_at` as read; a stale one (409) reads them again.
const desktop = window.desktop;
const $ = (id) => document.getElementById(id);

/** The host's answer, or an Error with its `detail` (and `status`). */
async function host(method, path, body) {
  const answer = await desktop.host(method, path, body);
  if (answer.ok) return answer.value;
  throw Object.assign(new Error(answer.detail), { status: answer.status });
}

function say(id, text) {
  const element = $(id);
  element.textContent = text ?? "";
  element.hidden = !text;
}

const lines = (text) =>
  text
    .split(/[\n,]/)
    .map((line) => line.trim())
    .filter(Boolean);
const listed = (value) => (value ?? "").split(",").filter(Boolean).join("\n");

const when = (iso) => new Date(iso).toLocaleString();
const size = (bytes) =>
  bytes > 1e9
    ? `${(bytes / 1e9).toFixed(1)} GB`
    : bytes > 1e6
      ? `${(bytes / 1e6).toFixed(1)} MB`
      : `${Math.ceil(bytes / 1e3)} KB`;

let read = null; // the settings as last read: { updated_at, values }

async function load() {
  read = await host("GET", "/settings");
  const v = read.values;
  $("allowed").value = listed(v.LUMINOUS_MONEY_ALLOWED_EMAILS);
  $("admins").value = listed(v.LUMINOUS_MONEY_ADMINS);
  $("backup-dir").value = v.LUMINOUS_MONEY_BACKUP_DIR;
  $("backup-daily").checked = !!v.LUMINOUS_MONEY_BACKUP_AT;
  $("backup-at").value = v.LUMINOUS_MONEY_BACKUP_AT || "03:00";
  $("backup-at").disabled = !v.LUMINOUS_MONEY_BACKUP_AT;
  $("backup-keep").value = v.LUMINOUS_MONEY_BACKUP_KEEP;
}

/** Save `changes`; on a stale read, read again and say so. */
async function save(changes, errorId, savedId) {
  say(errorId, "");
  try {
    read = await host("PATCH", "/settings", { updated_at: read.updated_at, changes });
    if (savedId) $(savedId).textContent = "Saved.";
    return true;
  } catch (error) {
    if (error.status === 409) {
      await load();
      say(errorId, "They'd changed since you opened this: here they are now. Save again?");
    } else say(errorId, error.message);
    return false;
  }
}

async function showBackups() {
  const status = await host("GET", "/status");
  $("backup-status").textContent = status.backup
    ? `Last backup ${when(status.backup.made_at)}.`
    : "No backup yet.";
  const list = $("backup-list");
  list.replaceChildren();
  for (const backup of await host("GET", "/backups")) {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = `${when(backup.made_at)} · ${size(backup.bytes)}`;
    name.title = backup.name;
    const restore = document.createElement("button");
    restore.className = "quiet";
    restore.textContent = "Restore…";
    restore.addEventListener("click", () => restoreFrom(backup.file, when(backup.made_at)));
    item.append(name, restore);
    list.append(item);
  }
  if (!list.children.length) {
    const none = document.createElement("li");
    none.textContent = "None in this folder yet.";
    list.append(none);
  }
}

async function restoreFrom(file, label) {
  say("restore-error", "");
  const sure = confirm(
    `Replace everything here with the backup from ${label}? What's here now is gone ` +
      "(Back up now first to keep it)."
  );
  if (!sure) return;
  document.body.style.cursor = "wait";
  try {
    await host("POST", "/restore", { file });
    alert("Restored. Sign in again in Luminous Money's window.");
    await load();
    await showBackups();
  } catch (error) {
    say("restore-error", error.message);
  } finally {
    document.body.style.cursor = "";
  }
}

/**
 * First run, in two steps. 1: the admin's account. Their email is saved first (the only one that
 * may sign up, and the admin), then the account is made and the window signed in to it, once the
 * stack is up. 2: anyone else's email, or skip.
 */
function setUpMode() {
  $("title").textContent = "Welcome to Luminous Money";
  $("setup").hidden = false;
  $("setup-name").focus();
  let you = null;

  $("setup-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    say("setup-error", "");
    const email = $("setup-you").value.trim().toLowerCase();
    const busy = (doing) => {
      $("setup-doing").textContent = doing ?? "";
      $("setup-submit").disabled = !!doing;
    };
    busy("Starting Luminous Money…");
    try {
      const v = read.values;
      if (v.LUMINOUS_MONEY_ALLOWED_EMAILS !== email || v.LUMINOUS_MONEY_ADMINS !== email) {
        const changes = { LUMINOUS_MONEY_ALLOWED_EMAILS: email, LUMINOUS_MONEY_ADMINS: email };
        if (!(await save(changes, "setup-error"))) return;
      }
      busy("Creating your account…");
      const made = await desktop.createAccount({
        name: $("setup-name").value.trim(),
        email,
        password: $("setup-password").value,
      });
      if (!made.ok) return say("setup-error", made.detail);
      you = email;
      $("setup-password").value = "";
      $("setup").hidden = true;
      $("others").hidden = false;
      $("setup-others").focus();
    } finally {
      busy(null);
    }
  });

  const finish = async (others) => {
    say("others-error", "");
    if (others.length > 0) {
      const everyone = [...new Set([you, ...others.map((email) => email.toLowerCase())])];
      $("others-submit").disabled = true;
      $("others-skip").disabled = true;
      const saved = await save(
        { LUMINOUS_MONEY_ALLOWED_EMAILS: everyone.join(",") },
        "others-error"
      );
      $("others-submit").disabled = false;
      $("others-skip").disabled = false;
      if (!saved) return;
    }
    await desktop.setUp();
  };
  $("others-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void finish(lines($("setup-others").value));
  });
  $("others-skip").addEventListener("click", () => void finish([]));
}

function settingsMode() {
  $("title").textContent = "Settings";
  $("settings").hidden = false;

  $("users-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    await save(
      {
        LUMINOUS_MONEY_ALLOWED_EMAILS: lines($("allowed").value).join(","),
        LUMINOUS_MONEY_ADMINS: lines($("admins").value).join(","),
      },
      "users-error",
      "users-saved"
    );
  });
  $("reset-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    say("reset-error", "");
    say("reset-link", "");
    try {
      const { link } = await host("POST", "/reset-link", { email: $("reset-email").value.trim() });
      say("reset-link", link);
    } catch (error) {
      say("reset-error", error.message);
    }
  });

  $("backup-daily").addEventListener("change", () => {
    $("backup-at").disabled = !$("backup-daily").checked;
  });
  $("backup-dir-change").addEventListener("click", async () => {
    const chosen = await desktop.chooseFolder();
    if (chosen) $("backup-dir").value = chosen;
  });
  $("backups-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const saved = await save(
      {
        LUMINOUS_MONEY_BACKUP_DIR: $("backup-dir").value,
        LUMINOUS_MONEY_BACKUP_AT: $("backup-daily").checked ? $("backup-at").value : "",
        LUMINOUS_MONEY_BACKUP_KEEP: String($("backup-keep").value),
      },
      "backups-error",
      "backups-saved"
    );
    if (saved) await showBackups();
  });
  $("backup-now").addEventListener("click", async () => {
    $("backup-now").disabled = true;
    $("backup-status").textContent = "Backing up…";
    try {
      await host("POST", "/backups");
    } catch (error) {
      say("restore-error", error.message);
    } finally {
      $("backup-now").disabled = false;
      await showBackups();
    }
  });
  $("restore-file").addEventListener("click", async () => {
    const file = await desktop.chooseBackup();
    if (file) await restoreFrom(file, file.split(/[\\/]/).pop());
  });

  $("login").addEventListener("change", () => desktop.setStartsAtLogin($("login").checked));
  $("open-home").addEventListener("click", () => desktop.open("home"));
  $("open-logs").addEventListener("click", () => desktop.open("logs"));
  $("stop").addEventListener("click", () => {
    if (confirm("Stop Luminous Money? Your books stop being reachable until you open it again."))
      desktop.stop();
  });
}

// Remote access (docs/milestones/remote-access): its two settings are the host's; everything else
// (status, devices, pairing) is the endpoint's, through the host's `POST /remote`.
const remote = (method, path, body) => host("POST", "/remote", { method, path, body });
let pairingTimer = null;
let pairingLink = null;

async function showRemote() {
  const on = read.values.LUMINOUS_MONEY_REMOTE_ACCESS === "on";
  $("remote-off").hidden = on;
  $("remote-on").hidden = !on;
  if (document.activeElement !== $("remote-relay"))
    $("remote-relay").value = read.values.LUMINOUS_MONEY_REMOTE_RELAY;
  if (document.activeElement !== $("remote-relay-on"))
    $("remote-relay-on").value = read.values.LUMINOUS_MONEY_REMOTE_RELAY;
  $("remote-direct").checked = read.values.LUMINOUS_MONEY_REMOTE_DIRECT !== "off";
  if (!on) return;
  const status = (await host("GET", "/status")).remote;
  const relay = status.relay ?? (read.values.LUMINOUS_MONEY_REMOTE_RELAY || "the relay");
  $("remote-status").textContent =
    status.tunnel === "connected"
      ? `Connected to ${relay}.`
      : status.tunnel === "offline"
        ? `Can't reach ${relay}${status.error ? ` (${status.error})` : ""}: trying again.`
        : `Connecting to ${relay}…`;
  say(
    "remote-warning",
    status.watch?.state === "mismatch"
      ? `This relay is serving app files that aren't its release's (${status.watch.detail}). It may be able to read your remote traffic: turn remote access off, or use another relay.`
      : ""
  );
  await showDevices();
}

async function showDevices() {
  const list = $("remote-devices");
  // Not while a name is being typed.
  if (list.contains(document.activeElement)) return;
  let devices;
  try {
    devices = await remote("GET", "/devices");
  } catch {
    return;
  }
  $("remote-none").hidden = devices.length > 0;
  list.replaceChildren();
  for (const device of devices) {
    const item = document.createElement("li");
    const who = document.createElement("div");
    const name = document.createElement("input");
    name.value = device.name;
    name.setAttribute("aria-label", "The device's name");
    const about = document.createElement("small");
    about.textContent = [
      device.path === "direct" ? "connected directly" : device.path ? "through the relay" : null,
      device.last_used_at ? `used ${when(device.last_used_at)}` : "not used yet",
      device.device !== device.name ? device.device : null,
    ]
      .filter(Boolean)
      .join(" · ");
    who.append(name, about);
    const rename = document.createElement("button");
    rename.className = "quiet";
    rename.textContent = "Rename";
    rename.addEventListener("click", () =>
      changeDevice("PATCH", device, { name: name.value.trim(), updated_at: device.updated_at })
    );
    const removing = document.createElement("button");
    removing.className = "quiet";
    removing.textContent = "Remove";
    removing.addEventListener("click", () => {
      if (confirm(`Remove ${device.name}? It can't reach this computer until it's paired again.`))
        void changeDevice("DELETE", device, { updated_at: device.updated_at });
    });
    item.append(who, rename, removing);
    list.append(item);
  }
}

async function changeDevice(method, device, body) {
  say("remote-error", "");
  try {
    await remote(method, `/devices/${device.id}`, body);
  } catch (error) {
    say(
      "remote-error",
      error.status === 409 ? "It had changed since you looked: here it is now." : error.message
    );
  }
  document.activeElement?.blur();
  await showDevices();
}

function showPairing(view) {
  $("remote-pairing").hidden = false;
  pairingLink = view.link;
  // The code only while it can be used.
  const waiting = view.status === "waiting";
  $("remote-pairing").classList.toggle("done", !waiting);
  $("remote-qr").hidden = !waiting;
  $("remote-scan").hidden = !waiting;
  $("remote-copy").hidden = !waiting;
  if (waiting && view.qr)
    $("remote-qr").innerHTML = view.qr; // the endpoint's SVG of the link
  else $("remote-qr").replaceChildren();
  $("remote-until").textContent = new Date(view.expires_at).toLocaleTimeString();
  $("remote-pairing-said").textContent = {
    waiting: "Waiting for your phone…",
    paired: `Paired: ${view.device?.name ?? "a device"}. Name it below if you like.`,
    wrong_code: "A device tried to pair with the wrong code: make a new one.",
    expired: "This code has ended: make a new one.",
  }[view.status];
}

async function pairDevice() {
  say("remote-error", "");
  clearInterval(pairingTimer);
  try {
    showPairing(await remote("POST", "/pairing"));
  } catch (error) {
    return say("remote-error", error.message);
  }
  pairingTimer = setInterval(async () => {
    let view;
    try {
      view = await remote("GET", "/pairing");
    } catch {
      return;
    }
    showPairing(view);
    if (view.status !== "waiting") {
      clearInterval(pairingTimer);
      pairingTimer = null;
      await showDevices();
    }
  }, 1000);
}

async function pairingDone() {
  clearInterval(pairingTimer);
  pairingTimer = null;
  pairingLink = null;
  $("remote-pairing").hidden = true;
  $("remote-qr").replaceChildren();
  await remote("DELETE", "/pairing").catch(() => undefined);
}

function remoteMode() {
  $("remote-turn-on").addEventListener("click", async () => {
    const changes = {
      LUMINOUS_MONEY_REMOTE_ACCESS: "on",
      LUMINOUS_MONEY_REMOTE_RELAY: $("remote-relay").value.trim(),
    };
    if (await save(changes, "remote-off-error")) await showRemote();
  });
  $("remote-turn-off").addEventListener("click", async () => {
    if (!confirm("Turn remote access off? Your devices are kept: on again, they work again."))
      return;
    await pairingDone();
    if (await save({ LUMINOUS_MONEY_REMOTE_ACCESS: "off" }, "remote-error")) await showRemote();
  });
  $("remote-relay-save").addEventListener("click", async () => {
    if (!confirm("Use another relay? Every device will have to pair again.")) return;
    await pairingDone();
    const changes = { LUMINOUS_MONEY_REMOTE_RELAY: $("remote-relay-on").value.trim() };
    if (await save(changes, "remote-error")) await showRemote();
  });
  $("remote-identity").addEventListener("click", async () => {
    if (!confirm("A new identity for this computer? Every device is removed, and pairs again."))
      return;
    await pairingDone();
    try {
      await remote("POST", "/identity");
    } catch (error) {
      say("remote-error", error.message);
    }
    await showRemote();
  });
  $("remote-direct").addEventListener("change", async () => {
    const changes = { LUMINOUS_MONEY_REMOTE_DIRECT: $("remote-direct").checked ? "on" : "off" };
    await save(changes, "remote-error");
    await showRemote();
  });
  $("remote-pair").addEventListener("click", () => void pairDevice());
  $("remote-done").addEventListener("click", () => void pairingDone());
  $("remote-copy").addEventListener("click", () => {
    if (pairingLink) void navigator.clipboard.writeText(pairingLink);
  });
  setInterval(() => void showRemote().catch(() => undefined), 5000);
}

async function start() {
  await load();
  if (location.hash === "#setup") return setUpMode();
  settingsMode();
  $("login").checked = await desktop.startsAtLogin();
  const status = await host("GET", "/status");
  $("about").textContent =
    `Version ${status.version}, at ${status.origin}. Its folder: ${status.home}`;
  await showBackups();
  remoteMode();
  await showRemote();
}

start().catch((error) => {
  document.body.textContent = `Settings couldn't load: ${error.message}`;
});
