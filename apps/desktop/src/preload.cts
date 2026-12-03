/**
 * What Settings and Setup (ui/settings.js) may ask of the app: the host's API (the calls the app
 * allows), choosing a folder or a backup, starting at login, opening its folders, and Setup's
 * account.
 */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("desktop", {
  host: (method: string, path: string, body?: unknown) =>
    ipcRenderer.invoke("host", method, path, body),
  chooseFolder: () => ipcRenderer.invoke("choose-folder"),
  chooseBackup: () => ipcRenderer.invoke("choose-backup"),
  startsAtLogin: () => ipcRenderer.invoke("starts-at-login"),
  setStartsAtLogin: (on: boolean) => ipcRenderer.invoke("set-starts-at-login", on),
  open: (which: "home" | "logs" | "data") => ipcRenderer.invoke("open", which),
  version: () => ipcRenderer.invoke("app-version"),
  stop: () => ipcRenderer.invoke("stop"),
  createAccount: (account: { name: string; email: string; password: string }) =>
    ipcRenderer.invoke("create-account", account),
  setUp: () => ipcRenderer.invoke("set-up"),
});
