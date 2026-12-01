import { join } from "node:path";

import { serve } from "@hono/node-server";
import { Hono } from "hono";

import { health } from "@luminous-money/db";

import { aiPort } from "./ai.js";
import { createApi } from "./api.js";
import { Bus } from "./bus.js";
import { config } from "./config.js";
import { LuDb } from "./db.js";
import { Files } from "./files.js";
import type { Role } from "./lutools.js";
import { Reflect } from "./reflect.js";
import { Routines } from "./routines.js";
import { Runner } from "./runner.js";

const db = new LuDb(join(config.dataDir, "lu.sqlite"));
const files = new Files(join(config.dataDir, "lu-files"));
const bus = new Bus();
const ai = aiPort(config.aiUrl);
const services = { ledgerUrl: config.ledgerUrl, appUrl: config.appUrl, aiUrl: config.aiUrl };

/** The person's role in a book, as the ledger says (null: not in it, or no such book). */
async function roleOf(user: string, book: string): Promise<Role | null> {
  const response = await fetch(
    `${config.ledgerUrl}/api/ledger/v1/books/${encodeURIComponent(book)}`,
    {
      headers: { "x-user-id": user },
    }
  );
  if (!response.ok) return null;
  return ((await response.json()) as { role?: Role | null }).role ?? null;
}

const runner = new Runner({ db, bus, files, ai, services, maxSteps: config.maxSteps, roleOf });
const routines = new Routines({ db, runner, ai, services, roleOf });
const reflect = new Reflect({ db, runner, ai });

const interrupted = db.settleInterrupted();
if (interrupted.length)
  console.warn(`${interrupted.length} chats were mid-answer at the last stop`);

const api = createApi({ db, bus, files, ai, runner, routines, reflect, services, roleOf });

// Its health, beside the API (not routed outside): for the stack's healthchecks and app's summary.
const root = new Hono();
root.get("/health", (c) =>
  c.json({ ...health("lu", db.db), running: runner.running, following: bus.followers })
);
root.route("/", api);

// Routines' schedules and gathered events, every half minute; budgets, hourly; the nightly look
// back, once a day after LU_REFLECT_AT (this server's clock). On the wall clock, so a machine
// that slept catches up when it wakes.
const [reflectHour, reflectMinute] = config.reflectAt.split(":").map(Number) as [number, number];
let lastBudgetCheck = 0;
let busy = false;
setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    await routines.tick();
    if (Date.now() - lastBudgetCheck > 3_600_000) {
      lastBudgetCheck = Date.now();
      await routines.checkBudgets();
    }
    const now = new Date();
    const day = now.toLocaleDateString("en-CA");
    if (
      db.getState("reflected-on") !== day &&
      now.getHours() * 60 + now.getMinutes() >= reflectHour * 60 + reflectMinute
    ) {
      db.setState_("reflected-on", day);
      void reflect.everyone().catch((error) => console.error("the look back failed:", error));
    }
  } catch (error) {
    console.error("lu's timer failed:", error);
  } finally {
    busy = false;
  }
}, 30_000).unref();

serve({ fetch: root.fetch, port: config.port, hostname: config.host }, (info) =>
  console.log(`lu listening on :${info.port} (${config.env})`)
);
