/* The installed app as a share target (the manifest's `share_target`, in vite.config.ts): photos
   or PDFs shared to it from another app are posted here, one or several. They're kept in a cache
   of their own, in order, for Capture receipt, which opens with them (src/web/lib/shared.ts).
   Loaded into the service worker ahead of Workbox's routes, so this answers the post first. */
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.pathname !== "/ui/share-receipt") return;
  event.respondWith(
    (async () => {
      const form = await event.request.formData();
      const files = form.getAll("receipt").filter((f) => f instanceof File);
      await caches.delete("shared-receipt");
      if (files.length) {
        const cache = await caches.open("shared-receipt");
        for (const [i, file] of files.entries())
          await cache.put(
            `/ui/shared-receipt/${i}`,
            new Response(file, {
              headers: {
                "Content-Type": file.type || "application/octet-stream",
                "X-Filename": encodeURIComponent(file.name),
              },
            })
          );
      }
      return Response.redirect(new URL("/ui/receipt?shared=1", self.location.origin).href, 303);
    })()
  );
});
