/**
 * Remote access is an endcap (docs/milestones/remote-access/PLAN.md, "The endcap"): it lives in
 * the relay's service worker on the phone and the `remote` endpoint on the instance, and nowhere
 * in the app. So none of the app's services depends on the protocol or imports it, and the PWA's
 * build has none of the relay's code in it: a direct install runs none of it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const APP_SERVICES = ["auth", "app", "ai", "mcp", "lu"];
const PROTOCOL = "@luminous-money/remote-protocol";

function files(dir: string, pattern: RegExp): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules") return [];
    if (statSync(path).isDirectory()) return files(path, pattern);
    return pattern.test(name) ? [path] : [];
  });
}

describe("the endcap", () => {
  it("is in none of the app's services", () => {
    for (const service of APP_SERVICES) {
      const manifest = readFileSync(join(ROOT, "services", service, "package.json"), "utf8");
      expect(manifest, `services/${service} depends on the protocol`).not.toContain(PROTOCOL);
      for (const file of files(join(ROOT, "services", service, "src"), /\.tsx?$/))
        expect(readFileSync(file, "utf8"), file).not.toContain(PROTOCOL);
    }
  });

  it("is in none of the PWA's built files", () => {
    for (const file of files(join(ROOT, "services/app/dist/web"), /\.(js|html)$/)) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toContain("relay-sw");
      expect(text, file).not.toContain("lm-remote/1");
    }
  });
});
