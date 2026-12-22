/** The camera's photo size (Camera.tsx): it asks the camera for its most rather than the 640×480
 * a browser gives by default, and takes a photo of at most the size chosen in the camera itself,
 * High (4,000 px a side) unless this device chose Standard (2,000). A canvas stands in for a
 * phone's camera. */
import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures.js";
import { setUpUser } from "./support.js";

/** A camera of 3000×2250 (a canvas's stream), on any origin (the stack's, http://traefik, isn't a
 * secure one, where a browser offers none), keeping what the page asked it for. */
async function fakeCamera(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        enumerateDevices: async () => [
          { kind: "videoinput", deviceId: "fake", label: "", groupId: "" },
        ],
        getUserMedia: async (asked: MediaStreamConstraints) => {
          (window as unknown as { asked: unknown }).asked = asked;
          const canvas = document.createElement("canvas");
          canvas.width = 3000;
          canvas.height = 2250;
          const draw = canvas.getContext("2d")!;
          draw.fillStyle = "#f4f1ea";
          draw.fillRect(0, 0, 3000, 2250);
          setInterval(() => draw.fillRect(0, 0, 1, 1), 100); // frames keep coming
          return canvas.captureStream(10);
        },
      },
    });
  });
}

/** Take a photo once the camera's showing. */
async function shoot(page: Page) {
  const video = page.locator(".camera video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Take photo" }).click();
}

/** The width of the newest photo waiting to be sent. */
async function shotWidth(page: Page, n: number): Promise<number> {
  const thumbs = page.getByRole("list", { name: "Receipts to send" }).locator("img");
  await expect(thumbs).toHaveCount(n);
  const img = thumbs.nth(n - 1);
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  return img.evaluate((i: HTMLImageElement) => i.naturalWidth);
}

test("a photo is the camera's most, up to the photo size chosen in the camera, which is kept", async ({
  page,
}) => {
  const { book } = await setUpUser(page);
  await fakeCamera(page);
  await page.goto(`/ui/books/${book.id}/ai`);
  const use = page.getByLabel("Use AI in this book");
  await use.click();
  await expect(use).toBeChecked();
  await page.getByRole("combobox", { name: "Provider" }).selectOption("fake");
  await expect(page.getByText(/Ready: the camera/)).toBeVisible();

  await page.goto(`/ui/books/${book.id}/receipt`);
  const size = page.getByRole("combobox", { name: "Photo size" });
  await expect(size).toHaveValue("high");
  await shoot(page);
  // It asked for the camera's most (asked for nothing, a browser gives 640×480), and kept all
  // 3,000 px of it.
  expect(await page.evaluate(() => (window as unknown as { asked: unknown }).asked)).toMatchObject({
    video: { width: { ideal: 4096 }, height: { ideal: 3072 } },
  });
  expect(await shotWidth(page, 1)).toBe(3000);

  await size.selectOption("standard");
  await page.reload();
  await expect(size).toHaveValue("standard");
  await shoot(page);
  expect(await shotWidth(page, 1)).toBe(2000);
});
