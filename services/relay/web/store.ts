/**
 * What a paired browser keeps, in IndexedDB (the service worker can't read local storage): the
 * pairing (the instance, the device and the device's key, non-extractable: usable, never read
 * out) and the instance's cookies. Shared by the loader and the service worker.
 */
import type { Cookie } from "@luminous-money/remote-protocol";

export type Pairing = {
  instance_id: string;
  device_id: string;
  root: CryptoKey;
  paired_at: string;
};

export type Stored = { pairing: Pairing; jar: Cookie[] };

const DB = "luminous-relay";
const STORE = "kv";

let opened: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  return (opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const request = work(db.transaction(STORE, mode).objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const get = <K extends keyof Stored>(key: K): Promise<Stored[K] | undefined> =>
  run("readonly", (store) => store.get(key));

export const set = <K extends keyof Stored>(key: K, value: Stored[K]): Promise<unknown> =>
  run("readwrite", (store) => store.put(value, key));

export const remove = (key: keyof Stored): Promise<unknown> =>
  run("readwrite", (store) => store.delete(key));
