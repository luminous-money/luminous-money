/** Production readiness: the system page, an admin's alone (named in the config, and confirmed). */
import { expect } from "@playwright/test";

import { test } from "./fixtures.js";
import { linkMailedTo, setUpUser } from "./support.js";

test.use({ storageState: { cookies: [], origins: [] } });

// Named in services/app/.env/test's LUMINOUS_MONEY_ADMINS (the API suite has its own).
const ADMIN = "ui-admin@test.local";

test("an admin finds System in the menu: what's running, and whether it's healthy", async ({
  page,
}) => {
  await page.request.post("/api/auth/v1/signup", {
    data: { name: "Admin", email: ADMIN, password: "a long enough admin passphrase" },
  });
  // A book first: without one, every page is setting one up.
  await page.request.post("/api/ledger/v1/books", { data: { name: "Ours" } });
  await page.goto(await linkMailedTo(ADMIN, "verify"));
  await expect(page.getByText("Your email address is confirmed.")).toBeVisible();

  await page.goto("/ui/");
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("link", { name: "System" }).click();

  await expect(page.getByRole("heading", { name: "System" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Release" })).toContainText("Running dev");
  await expect(page.getByRole("region", { name: "Release" })).toContainText(
    "Update checks are off"
  );
  const services = page.getByRole("region", { name: "Services" });
  await expect(services.getByRole("listitem")).toHaveCount(4);
  await expect(services).not.toContainText("down");
  await expect(page.getByRole("region", { name: "Data" })).toContainText("ledger.sqlite");
});

test("no one else sees it", async ({ page }) => {
  const { book } = await setUpUser(page);
  await page.goto(`/ui/books/${book.id}`);
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await expect(page.getByRole("link", { name: "Your account" })).toBeVisible();
  await expect(page.getByRole("link", { name: "System" })).toHaveCount(0);

  await page.goto("/ui/system");
  await expect(page.getByText(/not found/i)).toBeVisible();
});

test("on the desktop app, it says the desktop's way to upgrade and back up", async ({ page }) => {
  await setUpUser(page);
  // The e2e stack is a server: the facts are a desktop's, as app answers with
  // LUMINOUS_MONEY_DEPLOYMENT=desktop (its unit test checks that).
  await page.route("**/api/app/v1/system/access", (route) =>
    route.fulfill({ json: { admin: true } })
  );
  await page.route("**/api/app/v1/system", (route) =>
    route.fulfill({
      json: {
        version: "1.14.0",
        deployment: "desktop",
        services: [{ name: "app", status: "up", version: "1.14.0", schema: 28 }],
        data: { databases: [{ name: "ledger.sqlite", bytes: 4096 }], attachments: 0, total: 4096 },
        backup: { made_at: "2026-12-01T03:00:00Z", version: "1.14.0" },
        updates: {
          policy: "notify",
          upgrade_at: null,
          latest: {
            version: "1.15.0",
            name: null,
            url: "https://example.test/r",
            published_at: null,
          },
          newer: true,
          checked_at: "2026-12-01T05:00:00Z",
          error: null,
        },
      },
    })
  );
  await page.goto("/ui/system");

  const release = page.getByRole("region", { name: "Release" });
  await expect(release).toContainText("download it from the release and install it over this one");
  await expect(release).not.toContainText("luminous-money upgrade");
  const data = page.getByRole("region", { name: "Data" });
  await expect(data).toContainText("The tray's Back up now makes one");
  await expect(data).not.toContainText("luminous-money backup");
});
