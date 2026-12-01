import { join } from "node:path";

import { serve } from "@hono/node-server";

import { health } from "@luminous-money/db";

import { createApp } from "./app.js";
import { config } from "./config.js";
import { AppDb } from "./db.js";
import { httpLedger } from "./ledger.js";
import { httpAi } from "./ai.js";
import { external, providersFrom } from "./categorize/external.js";
import { historyCategorizer } from "./categorize/history.js";
import { items } from "./categorize/items.js";
import { rules } from "./categorize/rules.js";
import { healthy, startDaily } from "./daily.js";
import { historyFrom } from "./migrate/history.js";
import { MigrationStore } from "./migrate/store.js";
import { readWaiting } from "./orders/read.js";
import { OrdersStore } from "./orders/store.js";
import { shopsJob } from "./orders/sync.js";
import { httpLu } from "./lu.js";
import { httpShops } from "./shops.js";
import { createSystem } from "./system.js";
import { pricesJob } from "./prices.js";
import { schedulesJob } from "./schedules.js";
import { Sealer } from "./simplefin/crypto.js";
import { SimplefinStore } from "./simplefin/store.js";
import { simplefinJob } from "./simplefin/sync.js";

const { port, webRoot } = config;
const db = new AppDb(join(config.dataDir, "app.sqlite"));
const ledgerFor = (user: string) => httpLedger(config.ledgerUrl, user);
// The categorization chain: the user's rules, then history (payees, with any imported history
// from a migration, then items), then any configured providers. Receipts and Suggest categories
// add the book's AI at the end (M16).
const migrations = new MigrationStore(db.db);
const categorizers = [
  rules((book) => db.rules(book)),
  historyCategorizer((book) => historyFrom(migrations.history(book))),
  items,
  ...providersFrom(config.categorizers).map((p) => external(p)),
];

// Bank feeds: credentials sealed with SIMPLEFIN_ENCRYPTION_KEY (required: config.ts).
const shopsFor = (user: string) => httpShops(config.shopsUrl, user);
// Shops' charges waiting for their bank's copy (orders/read.ts) are tried again after each bank
// feed sync brings a book's transactions in.
const orderDeps = {
  db,
  orders: new OrdersStore(db.db),
  ledgerFor,
  aiFor: (user: string) => httpAi(config.aiUrl, user),
  categorizers,
  shopsFor,
};
// Lu (optional): told what a sync, an import or a receipt brought, for its routines.
const lu = httpLu(config.luUrl);
const simplefin = {
  staged: (book: string, ids: string[]) => lu.happened(book, "sync", ids),
  store: new SimplefinStore(db.db),
  sealer: new Sealer(config.simplefin.encryptionKey, "SIMPLEFIN_ENCRYPTION_KEY"),
  policy: { hosts: config.simplefin.hosts, allowInsecure: config.simplefin.allowInsecure },
  synced: (books: string[]) => {
    for (const book of books)
      readWaiting(orderDeps, book).catch((error) =>
        console.error(`orders: reading ${book}'s waiting charges failed:`, error)
      );
  },
};
// Suggestions a migration was making when the app last stopped: they've stopped.
if (migrations.stopInterrupted()) console.log("migration: suggestions interrupted by a restart");
if (config.simplefin.mode === "on-demand")
  console.log(
    "LUMINOUS_MONEY_SIMPLEFIN_MODE is on-demand: bank feeds sync only when someone taps Sync now."
  );
if (simplefin.policy.allowInsecure)
  console.warn(
    "SIMPLEFIN_ALLOW_INSECURE is on: plain-HTTP SimpleFIN servers allowed. Test stacks only."
  );

const peers = {
  auth: config.authUrl,
  ledger: config.ledgerUrl,
  ai: config.aiUrl,
  gateway: config.gatewayUrl,
  domain: config.domain ?? null,
};
// The system page's facts, for the admins named in the config (and confirmed).
const system = createSystem({
  version: process.env["LUMINOUS_MONEY_VERSION"] ?? "dev",
  dataDir: config.dataDir,
  peers,
  policy: config.system.updates,
  upgradeAt: config.system.upgradeAt ?? null,
  repo: config.system.repo,
  deployment: config.system.deployment,
  schema: () => health("app", db.db).schema,
});
const admins = new Set(
  config.system.admins
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean)
);
if (!admins.size) console.warn("LUMINOUS_MONEY_ADMINS isn't set: no one sees the system page.");

serve(
  {
    fetch: createApp(webRoot, {
      db,
      ledgerFor,
      categorizers,
      simplefin,
      aiFor: (user) => httpAi(config.aiUrl, user),
      shopsFor,
      peers,
      system: { facts: system, admins },
      lu,
    }).fetch,
    port,
    hostname: config.host,
  },
  (info) => {
    console.log(`app listening on :${info.port} (${config.env}), serving the PWA from ${webRoot}`);
    startDaily(
      [
        schedulesJob(db, ledgerFor),
        pricesJob(db, ledgerFor),
        ...(config.simplefin.mode === "daily"
          ? [simplefinJob({ ...simplefin, db, ledgerFor, categorizers })]
          : []),
        shopsJob({ db, orders: orderDeps.orders, shopsFor }),
        system.job,
      ],
      healthy([config.ledgerUrl, config.shopsUrl])
    );
  }
);
