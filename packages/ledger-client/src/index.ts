/**
 * Typed client for the ledger service (`/api/ledger/v1`).
 *
 * `schema.ts` is generated from `openapi.json`, which is the ledger's own schema exported by
 * `pnpm generate`. Both are committed; `pnpm test` fails if they drift from the service.
 */
import createClient, { type ClientOptions } from "openapi-fetch";

import type { components, paths } from "./schema.js";

export type { components, operations, paths } from "./schema.js";

type Schemas = components["schemas"];
export type Transaction = Schemas["Transaction"];
export type TransactionIn = Schemas["TransactionIn"];
export type Posting = Schemas["Posting"];
export type Amount = Schemas["Amount"];
export type Directive = Schemas["Directive"];
export type Problem = Schemas["Problem"];
export type Account = Schemas["Account"];
export type Cost = Schemas["Cost"];
export type Book = Schemas["Book"];
export type AccountSummary = Schemas["AccountSummary"];
export type OpeningBalance = Schemas["OpeningBalance"];
export type AccountIn = Schemas["AccountIn"];
export type LedgerPage = Schemas["LedgerPage"];
export type LedgerRow = Schemas["LedgerRow"];
export type CompactTransaction = Schemas["CompactTransaction"];
export type Holdings = Schemas["Holdings"];
export type Holding = Schemas["Holding"];
export type CommodityOut = Schemas["CommodityOut"];
export type PriceOut = Schemas["PriceOut"];
export type FetchResult = Schemas["FetchResult"];
export type TradeIn = Schemas["TradeIn"];
export type TradePreview = Schemas["TradePreview"];
export type AccountPatch = Schemas["AccountPatch"];
export type OpeningHolding = Schemas["OpeningHolding"];
export type Backup = Schemas["Backup"];
export type FundLine = Schemas["FundLine"];
export type Fund = Schemas["Fund"];
export type Funds = Schemas["Funds"];
export type FundIn = Schemas["FundIn"];
export type FundPatch = Schemas["FundPatch"];
export type FundEntry = Schemas["FundEntry"];
export type FundHistory = Schemas["FundHistory"];
export type FundMove = Schemas["FundMove"];
export type FundMoveIn = Schemas["FundMoveIn"];
export type FundMovePatch = Schemas["FundMovePatch"];
export type FundHolding = Schemas["FundHolding"];
export type FundMovesIn = Schemas["FundMovesIn"];
export type FundAccount = Schemas["FundAccount"];
export type FundAccountIn = Schemas["FundAccountIn"];
export type FundAccountPatch = Schemas["FundAccountPatch"];
export type FundAccountPreview = Schemas["FundAccountPreview"];
export type FundAccountEffect = Schemas["FundAccountEffect"];
export type FundShare = Schemas["FundShare"];
export type FundBudgetIn = Schemas["FundBudgetIn"];
export type FundBudgetVersion = Schemas["FundBudgetVersion"];
export type SpendingTotal = Schemas["SpendingTotal"];
export type SpendingTotalIn = Schemas["SpendingTotalIn"];
export type BudgetStatus = Schemas["BudgetStatus"];
export type BudgetLine = Schemas["BudgetLine"];
export type Cover = Schemas["Cover"];
export type PooledAccount = Schemas["PooledAccount"];
export type FundChange = Schemas["FundChange"];
export type ShortTransaction = Schemas["ShortTransaction"];
export type ShortTake = Schemas["ShortTake"];

export function createLedgerClient(options: ClientOptions) {
  return createClient<paths>(options);
}

export type LedgerClient = ReturnType<typeof createLedgerClient>;
