import { join } from "node:path";

import { serve } from "@hono/node-server";
import { Hono } from "hono";

import { health, Sealer } from "@luminous-money/db";

import { createApi } from "./api.js";
import { config } from "./config.js";
import { AiDb } from "./db.js";
import { rolesFrom } from "./ledger.js";
import { claude } from "./providers/claude.js";
import { fake } from "./providers/fake.js";
import type { Provider } from "./providers/types.js";

const db = new AiDb(join(config.dataDir, "ai.sqlite"));
const providers: Provider[] = config.providers.map((name) =>
  name === "claude"
    ? claude({
        extractModel: config.claudeExtractModel,
        categorizeModel: config.claudeCategorizeModel,
      })
    : fake
);
if (config.providers.includes("fake"))
  console.warn("AI_PROVIDERS includes fake: receipts read without a model. Test stacks only.");

const api = createApi({
  db,
  sealer: new Sealer(config.encryptionKey, "AI_ENCRYPTION_KEY"),
  providers,
  roleOf: rolesFrom(config.ledgerUrl),
  chatModel: config.providers.includes("claude") ? config.claudeChatModel : "fake",
  memoriesOf: async (book, guidance, user) => {
    try {
      const response = await fetch(
        `${config.luUrl}/internal/books/${encodeURIComponent(book)}/memories`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ guidance, user }),
          signal: AbortSignal.timeout(3000),
        }
      );
      return response.ok ? ((await response.json()) as { memories: string[] }).memories : null;
    } catch {
      return null; // Lu isn't deployed, or is down: the book's guidance field, as before
    }
  },
});

// Its health, beside the API (not routed outside): for the stack's healthchecks and app's summary.
const root = new Hono();
root.get("/health", (c) => c.json(health("ai", db.db)));
root.route("/", api);

serve({ fetch: root.fetch, port: config.port, hostname: config.host }, (info) =>
  console.log(
    `ai listening on :${info.port} (${config.env}), providers: ${config.providers.join(", ")}`
  )
);
