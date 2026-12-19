/// <reference lib="dom" />
/** Photos shared to the installed app (the manifest's share target): the service worker keeps
 * them, in order, and Capture receipt opens with them, in the book chosen. */
import { expect } from "@playwright/test";

import { test } from "./fixtures.js";
import { JPEG, readFromReceipts, setUpUser } from "./support.js";

// The suite's stack is plain http on a name other than localhost: service workers need the
// origin treated as safe, which only full Chromium hears (as in updates.spec.ts).
const origin = new URL(process.env.LUMINOUS_MONEY_URL ?? "http://localhost:8080").origin;
test.use({
  launchOptions: {
    channel: "chromium",
    args: [`--unsafely-treat-insecure-origin-as-secure=${origin}`],
  },
});

test("photos shared to the installed app open Capture receipt with them, in the book chosen", async ({
  page,
}) => {
  const { session, book } = await setUpUser(page);
  const { data: other } = await session.ledger.POST("/api/ledger/v1/books", {
    body: { name: "Kael Shared" },
  });
  // The book you'd start in is the one last opened.
  await page.goto(`/ui/books/${book.id}`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) await page.reload();

  // As Android shares it: the file posted to the manifest's share target.
  await page.evaluate((bytes) => {
    const form = Object.assign(document.createElement("form"), {
      method: "POST",
      action: "/ui/share-receipt",
      enctype: "multipart/form-data",
    });
    const input = Object.assign(document.createElement("input"), { type: "file", name: "receipt" });
    input.multiple = true;
    const files = new DataTransfer();
    for (const name of ["first.jpg", "second.jpg"])
      files.items.add(new File([new Uint8Array(bytes)], name, { type: "image/jpeg" }));
    input.files = files.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  }, Array.from(JPEG));
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === `/ui/books/${book.id}/receipt` && url.searchParams.get("shared") === "1"
  );
  const strip = page.getByRole("list", { name: "Receipts to send" });
  await expect(strip.getByRole("listitem")).toHaveText(["1", "2"]);

  // Another book: the same files, kept until they're sent.
  await page.getByRole("combobox", { name: "Book" }).selectOption(other!.id);
  await expect(page).toHaveURL((url) => url.pathname === `/ui/books/${other!.id}/receipt`);
  await expect(strip.getByRole("listitem")).toHaveText(["1", "2"]);
  await page.getByRole("button", { name: "Send 2 receipts" }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/ui/books/${other!.id}`);
  expect(await page.evaluate(() => caches.has("shared-receipt"))).toBe(false);
  await readFromReceipts(other!.id, 2);

  // A share with no service worker to take it reaches the server, which opens Capture receipt.
  const direct = await page.request.post("/ui/share-receipt", { maxRedirects: 0 });
  expect([direct.status(), direct.headers()["location"]]).toEqual([303, "/ui/receipt?shared=1"]);
  await page.goto("/ui/receipt?shared=1");
  await expect(page.getByRole("status").filter({ hasText: "didn't arrive" })).toHaveText(
    "The shared files didn't arrive: share them again, or upload them."
  );
});
