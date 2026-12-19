/**
 * Files shared to the installed app (public/share-target.js keeps them, in order): Capture
 * receipt opens with them, and lets them go once they're sent. They stay until then, so choosing
 * another book (which opens Capture receipt again) still has them; the next share replaces them.
 */
const CACHE = "shared-receipt";
const PREFIX = "/ui/shared-receipt/";

/** The shared files, in order; none if there aren't any (or this browser keeps no caches). */
export async function sharedFiles(): Promise<File[]> {
  if (!("caches" in window)) return [];
  const cache = await caches.open(CACHE);
  const keys = (await cache.keys())
    .map((request) => new URL(request.url).pathname)
    .filter((path) => path.startsWith(PREFIX))
    .sort((a, b) => Number(a.slice(PREFIX.length)) - Number(b.slice(PREFIX.length)));
  const files: File[] = [];
  for (const key of keys) {
    const kept = await cache.match(key);
    if (!kept) continue;
    const blob = await kept.blob();
    const name = decodeURIComponent(kept.headers.get("X-Filename") ?? "") || "receipt";
    files.push(new File([blob], name, { type: blob.type }));
  }
  return files;
}

export async function forgetShared() {
  if ("caches" in window) await caches.delete(CACHE);
}
