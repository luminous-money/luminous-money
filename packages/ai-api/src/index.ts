/**
 * The ai service's API (M16), shared by the service, `app` and the PWA. The service owns
 * everything AI: each book's settings and its provider's credential, and two narrow operations
 * `app` composes: **extract** (what a receipt says, knowing nothing of the book) and
 * **categorize** (where a transaction's unconfirmed splits belong, never seeing an image). It
 * answers; `app` stages.
 */

export const PROVIDERS = ["claude", "fake"] as const;
/** `fake` answers without a model: test stacks only. */
export type ProviderName = (typeof PROVIDERS)[number];

export const EAGERNESS = ["reluctant", "average", "aggressive"] as const;
export type Eagerness = (typeof EAGERNESS)[number];

/** `GET /api/ai/v1/health`: the service is up, and which providers it can use. */
export type AiHealth = { status: "ok"; providers: ProviderName[] };

/** A book's AI settings. The credential itself never comes back: only whether there is one,
 * and whose (shared connections: a key is a person's, and a book uses one). */
export type AiSettings = {
  book_id: string;
  enabled: boolean;
  provider: ProviderName;
  credential: {
    set: boolean;
    hint: string | null;
    /** The caller's own key. */
    mine: boolean;
    /** Whose it is (null: the book's own, from before keys were people's). */
    owner_id: string | null;
  };
  /** Enabled, with a provider the service has and a credential: receipts can be read. */
  ready: boolean;
  /** Whether receipts are itemized: each line a split (capture's, and Read receipt's unless it says). */
  itemize: boolean;
  /** May the AI open accounts it thinks a transaction needs? */
  create_accounts: boolean;
  eagerness: Eagerness;
  /** What kinds of accounts you like, in your words. */
  guidance: string | null;
  /** May it suggest tags (the book's own, and `hsa-fsa-eligible`)? On by default. */
  suggest_tags: boolean;
  /** Null until first saved. */
  updated_at: string | null;
};

export type AiSettingsPatch = Partial<
  Pick<
    AiSettings,
    | "enabled"
    | "provider"
    | "itemize"
    | "create_accounts"
    | "eagerness"
    | "guidance"
    | "suggest_tags"
  >
> & { updated_at: string | null };

/** A key of the caller's (`GET /api/ai/v1/credentials`), never the key itself: its last four,
 * and the books using it. */
export type AiCredential = {
  id: string;
  provider: ProviderName;
  hint: string;
  created_at: string;
  books: string[];
};

/** An account in the chart, as categorizing sees it: the leaves it may choose from. */
export type ChartAccount = {
  name: string;
  type: string | null;
  display_name: string | null;
  /** What it's for, in the person's words. */
  description?: string | null;
};

/** A receipt as `app` sends it: base64, and its type (an image, or a PDF). */
export type ReceiptFile = { data: string; media_type: string; filename?: string | null };

/** `POST /api/ai/v1/books/:book/receipts/extract`: one step of reading a batch, a file at a
 * time in one conversation, so a receipt can carry on from one file into the next. The files
 * are the batch's so far, in the order the person added them: the last is the one to read now,
 * and `earlier` is what was read from each one before it, as it was answered then. */
export type ExtractIn = {
  files: ReceiptFile[];
  earlier: ExtractStep[];
  /** The book's today (a receipt without a year is from the last 12 months) and currency. */
  today: string;
  currency: string;
};

export const CARD_BRANDS = ["visa", "mastercard", "amex", "discover", "other"] as const;
export type CardBrand = (typeof CARD_BRANDS)[number];

/** One line of a receipt that makes up its total: an item, tax, a tip, a fee, a discount. */
export type ReceiptLine = {
  /** As printed ("EGGS HPPY 18"). */
  text: string;
  /** In plain words, when the print is abbreviated ("Happy Egg Co. eggs, 18 count"). */
  description: string | null;
  /** As printed: positive for what was paid for, negative for a discount. */
  amount: string;
};

/** One way a receipt was paid: a card, cash, a gift card. */
export type ReceiptPayment = {
  method: "card" | "cash" | "other" | null;
  brand: CardBrand | null;
  last_four: string | null;
  /** What it paid, as printed: positive. Null when the receipt doesn't say. */
  amount: string | null;
};

/** What one receipt says, and nothing about the book. Every part may be unknown. */
export type ReceiptFacts = {
  payee: string | null;
  date: string | null;
  /** Only when the receipt's differs from the book's. */
  currency: string | null;
  /** The whole receipt's total, every payment together (or what was refunded): positive. */
  total: string | null;
  /** The receipt's own words where the total was read ("TOTAL 23.50"). */
  total_evidence: string | null;
  /** Money back: a return. */
  refund: boolean;
  /** Every payment, in the order printed: one, or several for a split tender. */
  payments: ReceiptPayment[];
  /** The lines making up the total (not subtotals), summing to it. */
  lines: ReceiptLine[];
  /** The total less the lines' sum, when they still disagree after a second look; else null. */
  difference: string | null;
  /** Anything a person should know ("the tip is handwritten"). */
  note: string | null;
};

/** A receipt as one file shows it: one it begins, or one an earlier file began that it carries
 * on (`continues`: that receipt's number, counting every receipt the batch has reported from 1,
 * in order), with the whole receipt's facts as they're known now. */
export type ReceiptRead = ReceiptFacts & { continues: number | null };

/** What one file adds to a batch: the receipts it begins or carries on (none: it holds none). */
export type ExtractStep = { receipts: ReceiptRead[] };

/** A transaction with splits still to place, as `app` asks about it. */
export type CategorizeTransaction = {
  /** Opaque, unique within the request. */
  id: string;
  date: string;
  payee: string | null;
  narration: string | null;
  /** Its splits already known (where the money came from), as they move their accounts; a
   * receipt's say which card paid (`memo`), and a card that isn't one of the book's is on
   * `Assets:Unknown`. */
  known: { account: string; amount: string | null; memo?: string | null }[];
  /** The splits to place, by index, as they move their accounts (an expense is positive). */
  splits: { index: number; amount: string; memo: string | null }[];
  /** What the person said when they captured it (a receipt's prompt), if anything: it wins,
   * and may reshape the transaction (`SplitProposal.transactions`). */
  instructions?: string | null;
  /** Which of the batch the instructions cover it is, when they cover several ("receipt 2 of
   * 3, from file 4 of 5"): so "the 4th photo" can be told apart. */
  from?: string | null;
};

/** A confirmed transaction from the book that bears on the ones asked about. */
export type CategorizeHistory = {
  date: string;
  payee: string | null;
  narration: string | null;
  /** Each split's tags (none: left out). */
  postings: { account: string; amount: string | null; memo: string | null; tags?: string[] }[];
};

/** A tag the book uses: how many transactions have it, and its first and last dates (a trip's
 * tag spans its trip). */
export type BookTag = { name: string; count: number; first: string; last: string };

/** What the person's history says about one payee (from another system's history and the
 * book's own, recent transactions weighing more): where its transactions went, and for how
 * much (as they moved those accounts: an expense is positive). */
export type PayeeReference = {
  /** As it was last written. */
  payee: string;
  /** How many transactions, and the last one's date. */
  seen: number;
  last: string;
  /** The most usual first: its share (by weight, recent counting more), how many, and its
   * amounts' middle, lowest and highest. */
  accounts: {
    account: string;
    share: number;
    seen: number;
    typical: string | null;
    low: string | null;
    high: string | null;
  }[];
};

/** `POST /api/ai/v1/books/:book/categorize`. */
export type CategorizeIn = {
  transactions: CategorizeTransaction[];
  /** The leaves it may choose from. */
  accounts: ChartAccount[];
  history: CategorizeHistory[];
  /** The reference's entries for payees like these transactions' (none: not used). */
  reference?: PayeeReference[];
  /** The tags it may suggest (with the book's "Suggest tags" on): the book's own, and
   * `hsa-fsa-eligible` (HSA tracking), whether the book has it yet or not. */
  tags?: BookTag[];
  currency: string;
};

/** Where a transaction's splits belong. */
export type SplitProposal = {
  id: string;
  /** Accounts for the splits it could place, and tags for each (only ones it was offered). */
  splits: { index: number; account: string; tags?: string[] }[];
  /** The account the transaction as a whole belongs to, for the splits it didn't place. */
  fallback: string | null;
  /** Tags for the transaction as a whole (what the money was for). */
  tags?: string[];
  /** 0 to 1: how likely the person is to accept it unchanged. */
  confidence: number;
  /** One short sentence the person sees in review. */
  reason: string;
  /** Only for a transaction with instructions that change what it is (part of it left out, a
   * payment that was someone else's, one receipt made two): the transactions to make instead,
   * each balancing to zero, every posting with its account and amount. Empty otherwise. */
  transactions?: RewrittenTransaction[];
};

/** A transaction as the categorizer would make it, following what the person said. */
export type RewrittenTransaction = {
  date: string;
  payee: string | null;
  narration: string | null;
  postings: { account: string; amount: string; memo: string | null; tags?: string[] }[];
};

export type CategorizeOut = {
  proposals: SplitProposal[];
  /** Accounts it would open (only when the book lets it), used in its proposals. */
  new_accounts: string[];
  /** What answering cost (the ai service adds it). */
  cost?: AiCost;
};

/** `POST /api/ai/v1/books/:book/receipts/extract`'s answer: what the file adds, and what reading
 * it cost. */
export type ExtractOut = ExtractStep & { cost?: AiCost };

/** `POST /api/ai/v1/books/:book/loans/extract`: a lender's amortization schedule (a PDF or an
 * image), to read into rows. */
export type LoanTableIn = { file: ReceiptFile; currency: string };

/** One payment, as the schedule prints it: amounts as decimals, the date YYYY-MM-DD. */
export type LoanTableRow = {
  number: number | null;
  date: string | null;
  principal: string;
  interest: string;
  /** Escrow, or anything else paid with it, if the schedule has a column for it. */
  escrow: string | null;
  /** What's owed after it. */
  balance: string;
};

/** What a schedule says: its terms where it prints them, and every payment's row. */
export type LoanTableFacts = {
  lender: string | null;
  /** What was borrowed. */
  amount: string | null;
  /** The yearly rate, as a percent. */
  rate: string | null;
  payments: number | null;
  /** The first payment's due date. */
  first: string | null;
  rows: LoanTableRow[];
  note: string | null;
};

export type LoanTableOut = LoanTableFacts & { cost?: AiCost };

/** One call to a model, and what it cost, estimated from the usage it reported at the model's
 * list prices (USD). `usd` is null for a model whose prices aren't known. */
export type AiCall = {
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  usd: number | null;
};

/** What an operation's calls cost, together: their tokens, and the estimate (USD, null if any
 * model's prices aren't known). Every answer from the operations carries it as `cost`. */
export type AiCost = Omit<AiCall, "model" | "usd"> & {
  calls: number;
  models: string[];
  usd: number | null;
};

export const NO_COST: AiCost = {
  calls: 0,
  models: [],
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  usd: 0,
};

/** Two costs as one (an operation's calls, or several operations'). */
export function addCost(a: AiCost, b: AiCost | AiCall): AiCost {
  const calls = "calls" in b ? b.calls : 1;
  const models = "models" in b ? b.models : [b.model];
  return {
    calls: a.calls + calls,
    models: [...new Set([...a.models, ...models])],
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cache_read_input_tokens: a.cache_read_input_tokens + b.cache_read_input_tokens,
    cache_creation_input_tokens: a.cache_creation_input_tokens + b.cache_creation_input_tokens,
    usd: a.usd === null || b.usd === null ? null : a.usd + b.usd,
  };
}

/** Dollars as people read a small cost: "$0.0042", "$0.03", "$12.40"; unknown when null. */
export function formatUsd(usd: number | null): string {
  if (usd === null) return "an unknown amount";
  if (usd > 0 && usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

/** `GET /api/ai/v1/books/:book/usage`: the book's AI spending in a month (UTC), by operation. */
export type AiUsage = {
  /** YYYY-MM. */
  month: string;
  usd: number | null;
  calls: number;
  operations: {
    operation: "extract" | "categorize" | "loan-table";
    count: number;
    usd: number | null;
  }[];
};

// Lu, the in-app assistant: a person's own key and model, and one model step at a time.

/** What Lu's model calls are, as costs: a chat's turns, a routine's runs, the nightly look back
 * at chats (learning). Together they're the person's Chats bucket. */
export const LU_OPERATIONS = ["chat", "routine", "reflect"] as const;
export type LuOperation = (typeof LU_OPERATIONS)[number];

/** `GET /api/ai/v1/me/lu`: the person's settings for Lu. Their key pays wherever their chats
 * reach (Lu's decision 5). */
export type LuSettings = {
  provider: ProviderName;
  /** The model Lu runs on. */
  model: string;
  /** The default model, and others Lu has been checked with. */
  models: string[];
  credential: { set: boolean; hint: string | null; id: string | null };
  /** At most this much a month (USD) on Lu; null: no limit. */
  limit_usd: number | null;
  /** Whether the person has Lu on (on unless turned off; off counts only with a key). */
  enabled: boolean;
  /** Whether Lu can run: on, a provider here, and a key (or the fake provider). */
  ready: boolean;
  updated_at: string | null;
};

/** `PATCH /api/ai/v1/me/lu`, against `updated_at` (null if never saved). A key is one of the
 * person's (`credential_id`, null for none) or a new one pasted (`api_key`). */
export type LuSettingsPatch = {
  updated_at: string | null;
  provider?: ProviderName;
  model?: string;
  limit_usd?: number | null;
  enabled?: boolean;
  credential_id?: string | null;
  api_key?: string;
};

/** A tool, as the model is told of it. */
export type ChatTool = { name: string; description: string; input_schema: object };

/** `POST /api/ai/v1/me/chat`: one model step of a chat, on the person's key. Messages are the
 * Claude API's, kept by Lu exactly as they came (append-only; `role: "system"` for context the
 * app adds), and the answer streams back as `ChatEvent`s, a JSON line each. */
export type ChatStepIn = {
  chat_id: string;
  operation: LuOperation;
  system: string;
  tools: ChatTool[];
  messages: unknown[];
};

/** A line of a chat step's answer: text as it's written, then the whole message and its cost,
 * or what went wrong. */
export type ChatEvent =
  | { type: "text"; text: string }
  | {
      type: "done";
      message: { content: unknown[]; stop_reason: string | null; model: string };
      cost: AiCost;
    }
  | { type: "error"; status: number; detail: string; code?: string; cost: AiCost };

/** `GET /api/ai/v1/me/usage`: what Lu cost the person in a month (UTC): the Chats bucket, by
 * operation. `count` is chats (a chat, a routine's run, a night's look back), not their steps. */
export type LuUsage = {
  month: string;
  usd: number | null;
  calls: number;
  operations: { operation: LuOperation; count: number; usd: number | null }[];
};

/** Models Lu has been checked with (the first is the default unless the server says otherwise). */
export const LU_MODELS = [
  "claude-opus-5",
  "claude-sonnet-5",
  "claude-opus-5-5",
  "claude-fable-5-1",
];
