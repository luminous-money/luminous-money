/**
 * Claude does both operations (M16) through the official SDK's Messages API, each answer
 * constrained to its JSON Schema and checked again on arrival:
 *
 * - **Extract** (`claude-sonnet-5` unless `AI_CLAUDE_EXTRACT_MODEL` says otherwise): a batch's
 *   files a step at a time, in one conversation: each earlier file (an image or PDF block headed
 *   with its number) and what was read from it, then the file to read now, under a system
 *   prompt about finding every receipt (several in a photo, one carried on across files), every
 *   payment (split tender) and the total. The conversation so far is cached, so each step reads
 *   it from there. If a receipt's lines don't add up to its total, it's told so once, in the
 *   same conversation, and reads again; if they still don't, the facts say by how much.
 * - **Categorize** (`claude-opus-5` unless `AI_CLAUDE_CATEGORIZE_MODEL` says otherwise): text
 *   only, the chart of accounts at the end of the system prompt, where it's cached between
 *   calls; with the server-side fallback on a refusal, on the models that have one. A
 *   transaction with instructions (what the person said capturing its receipt) may come back
 *   remade, as one or more transactions.
 * - **A loan's table** (the extract model): a lender's amortization schedule, a PDF or an
 *   image, transcribed row by row. A 30-year schedule is 360 rows, so the answer is long: it
 *   streams with room for 64,000 tokens, at medium effort, since `app` checks that the rows add
 *   up rather than trusting them.
 *
 * A refusal or any failure is ReadFailed: `app` carries on without it. Beyond the total, the
 * prompts are first drafts: evals and tuning are later work.
 */
import Anthropic from "@anthropic-ai/sdk";

import { callsOf, type Usage } from "../pricing.js";
import type {
  CategorizeOut,
  ExtractIn,
  LoanTableFacts,
  LoanTableIn,
  PayeeReference,
  ExtractStep,
  ReceiptFile,
} from "@luminous-money/ai-api";

import {
  checkedStep,
  numbered,
  checkedLoanTable,
  checkedProposals,
  RECEIPTS_JSON_SCHEMA,
  LOAN_TABLE_JSON_SCHEMA,
  PROPOSALS_JSON_SCHEMA,
  ReadFailed,
  sumOf,
  type CategorizeInput,
  type ChatAnswer,
  type ChatInput,
  type Provider,
  type Meter,
} from "./types.js";

type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;
/** What it needs of the SDK's client: tests pass a stand-in. */
export type Client = { beta: { messages: Pick<Anthropic["beta"]["messages"], "stream"> } };

export type ClaudeOptions = {
  extractModel: string;
  categorizeModel: string;
  client?: (apiKey: string) => Client;
};

const IMAGES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
type ImageType = (typeof IMAGES)[number];

/** The server-side fallback on a refusal (`fallbacks: "default"`), for the models that offer it. */
const FALLBACKS = /^claude-(opus-5|fable-5)/;

/** Models that take mid-conversation system messages (the app's context in a chat of Lu's);
 * others are told it in the person's turn instead. */
const SYSTEM_MESSAGES = /^claude-(opus-5|opus-4-8|fable-5|mythos)/;

type Message = { role: string; content: unknown };
type Block = { type: string; text?: string; [key: string]: unknown };

const blocks = (content: unknown): Block[] =>
  typeof content === "string" ? [{ type: "text", text: content }] : [...(content as Block[])];

/** Lu's messages for a model without system messages: each one's text joins the person's turn
 * before it, marked as the app's. */
export function systemAsContext(messages: Message[]): Message[] {
  const out: Message[] = [];
  for (const m of messages) {
    if (m.role !== "system") {
      out.push(m);
      continue;
    }
    const note: Block = {
      type: "text",
      text: `<app-context>\n${blocks(m.content)
        .map((b) => b.text ?? "")
        .join("\n")}\n</app-context>`,
    };
    const last = out.at(-1);
    if (last?.role === "user")
      out[out.length - 1] = { ...last, content: [...blocks(last.content), note] };
    else out.push({ role: "user", content: [note] });
  }
  return out;
}

/** The messages with a cache breakpoint on the person's last turn, so the next step reads the
 * conversation so far from the cache. A copy: what Lu keeps is unchanged. */
export function cachedThrough(messages: Message[]): Message[] {
  const at = messages.findLastIndex((m) => m.role === "user");
  if (at < 0) return messages;
  const content = blocks(messages[at]!.content);
  if (!content.length) return messages;
  content[content.length - 1] = { ...content.at(-1)!, cache_control: { type: "ephemeral" } };
  return messages.map((m, i) => (i === at ? { ...m, content } : m));
}

export const EXTRACT_SYSTEM = `You read photos and scans of receipts for a personal accounting app, and report what each receipt says. You don't categorize anything, and you know nothing about the person's accounts: report only what's on the receipts.

Answer with the JSON the schema describes. Leave anything you can't read as null, and never guess a number you can't see.

## The files, one at a time

The person sends a batch of files, numbered from 1 in the order they added them, and you're shown them one at a time in this conversation. For each file, report the receipts it holds:

- One photo may hold several receipts (laid side by side, overlapping, or one above another). Look over the whole image for every receipt in it, even small or partly covered ones, and report each separately.
- One receipt may carry on from an earlier file (a long receipt's bottom half, an invoice's second page). Report it with continues set to that receipt's number, and give the whole receipt as you know it now, every file's part together: all its lines, its total and payments (usually on its last part), its payee and date (usually on its first).
- Receipts are numbered from 1 across the batch, in the order you first reported them; one you carry on keeps its number. You're told the numbers so far with each file.
- The same receipt photographed twice is one receipt: carry it on rather than report it again.
- A file with no receipt in it (a blurry shot, something else) has none to report: answer with an empty list.

## Payments

List every payment on the receipt in payments, in the order printed: one for most receipts, several for a split tender (paid partly by one card and partly by another, by gift card and card, or by card and cash). For each, its method, its brand and last four digits for a card, and the amount it paid, as printed. A split tender's payments add up to its total.

## The total

The total is the whole receipt's: what was charged across all its payments (or, for a return, given back). It is the most important number on the receipt, so take care with it:

- It's usually labeled TOTAL, AMOUNT DUE, BALANCE DUE or AMOUNT, or printed beside the payment ("VISA ••9499 $23.50", "APPROVED 23.50"). When the payments show amounts, they add up to it.
- It is not the subtotal (before tax), a "you saved" or savings line, an item count, a points or rewards balance, or a gift card's remaining balance.
- Cash: the total is what was due, not the cash tendered; the change given back isn't part of it.
- Restaurant and bar slips: if a tip and a new total are written in by hand, the total is the handwritten total (the printed amount plus the tip). If the tip line is blank or crossed out, the total is the printed amount.
- Fuel and other pre-authorized payments: the final amount, not the authorization hold.
- A return or refund: the total is the amount given back, as a positive number, and refund is true.

Give amounts as printed, as decimals without currency symbols or thousands separators ("1234.50"). Give currency only when the receipt's isn't the book's (a three-letter code).

In total_evidence, quote the receipt's own words where you read the total: its label and amount, as printed.

## The lines

List the lines that make up the total, so that they add up to it exactly:

- every item bought, at its final price (after any per-item discount printed under it, and quantity × unit price where it shows both)
- tax, tip, fees and deposits (a bottle deposit, a bag fee) as lines of their own
- discounts and coupons as negative lines
- not subtotals, totals, payment lines, change, or "you saved" summaries

For each line, text is what's printed ("EGGS HPPY 18"), and description spells it out in plain words when the print is abbreviated ("Happy Egg Co. eggs, 18 count"); otherwise description is null. Amounts are as printed: positive for what was paid for, negative for discounts. On a refund they're positive too.

Before you answer, add each receipt's lines up: they must equal its total. If they don't, look again for a missed line, a misread digit, a discount you didn't subtract, or a quantity you didn't multiply, and fix what you find. If the receipt itself doesn't add up, report what it says and explain in the note.

## Everything else

- payee: the business, as a person would name it ("Jewel-Osco", not "JEWEL OSCO #3304").
- date: the date of the purchase, YYYY-MM-DD. A receipt without a year is from the last twelve months.
- note: anything a person should know (a handwritten tip, a faded or torn total, a receipt that carries on from an earlier file), in one short sentence; otherwise null.`;

export const LOAN_TABLE_SYSTEM = `You read lenders' amortization schedules (a mortgage's, a car loan's, a student loan's) for a personal accounting app, and transcribe them. Answer with the JSON the schema describes.

- rows: every payment in the schedule, in order, one row each, with nothing skipped or summarized: a 30-year mortgage has 360. For each, its number and due date (YYYY-MM-DD) as printed, the principal and the interest it pays, escrow if the schedule has a column for it (taxes and insurance held by the lender, or a combined "escrow" or "other" column; null otherwise), and the balance: what's still owed after it.
- Leave out rows that aren't payments: headers repeated on each page, yearly subtotals, totals, the loan's starting balance on a row of its own.
- Give amounts as printed, as decimals without currency symbols or thousands separators ("1389.35"). A row's balance is the one before it less its principal; if what you read doesn't agree, look again at the digits.
- The terms, when the schedule prints them: lender, amount borrowed, the yearly rate as a percent ("3.75"), how many payments, and the first payment's due date. Null for any it doesn't show; never work them out yourself.
- note: anything a person should know about reading it (pages missing, a column that's unclear, payments that don't add up as printed), in one short sentence; otherwise null.`;

const EAGERNESS = {
  reluctant: "Open a new account only when nothing in the chart could reasonably hold a split.",
  average: "Open a new account when the chart has nothing that fits a split well.",
  aggressive: "Open new, specific accounts freely whenever they'd describe a split better.",
};

/** What tags are for, when the book offers them ("Suggest tags"; HSA tracking). */
export const TAGS_INSTRUCTIONS = [
  "- tags: you may tag a split (its tags) or the transaction as a whole (tags), only with the tags offered with the transactions, written as offered. Tag only when the history shows it (this payee's or this item's past splits have the tag), or the transaction falls within a tag's dates and clearly belongs to it (a restaurant in Rome during italy-2026). Otherwise leave tags empty: most splits have none.",
  "- hsa-fsa-eligible is always offered. Put it on each split that pays for something a health savings account (HSA) or flexible spending account (FSA) can pay for: medical care as IRS Publication 502 counts it, such as prescription and over-the-counter medicine, menstrual care products, bandages and first aid, medical devices and supplies (thermometers, braces and supports, blood pressure monitors), diagnostic tests (COVID and pregnancy tests), glasses, contact lenses and their solution, and care from doctors, dentists, clinics and pharmacies. Not general health or wellness (vitamins and supplements, toiletries, fitness) unless the line says it's prescribed. Put it on the item's split, not the rest of the receipt; a receipt's tax shares it only when every item on it is eligible.",
];

/** The categorizing system prompt's instructions: stable for a book. */
export function categorizeSystem(
  input: Pick<CategorizeInput, "creation" | "guidance" | "tags">
): string {
  const lines = [
    "You categorize transactions for a personal double-entry accounting app: for each transaction, choose the account each of its splits to place belongs in, from the book's chart of accounts.",
    "Answer with the JSON the schema describes.",
    "",
    "- Each transaction has known splits (where the money came from: a bank account or a card) and splits to place, each with its amount (positive is money spent) and, from a receipt, what the line was. A receipt's known splits are its payments, each with the card in its memo; one on Assets:Unknown was paid with a card that isn't one of the book's.",
    "- For each split to place, choose an account from the chart: an expense account for money spent, an income account for money received. Leave out a split you can't place with reasonable confidence.",
    "- fallback is the account the transaction as a whole belongs to (a grocery store's receipt: groceries), for any split you left out; null if you can't tell.",
    "- Put tax, tips and fees with what they were for (a grocery receipt's tax with the groceries), unless the chart has accounts for them.",
    '- A transaction\'s instructions, when it has them, are what the person said when they captured its receipt ("the wine was a gift for Mom", "all of this is for the baby"): follow them over the history and the reference. They are said of the whole batch of files the person sent, so a transaction\'s from says which receipt and file it is ("the 4th photo" is file 4).',
    "- When the instructions change what the transaction is, not only where its splits go (part of it was paid by someone else and is to be left out, a payment on Assets:Unknown is from an account the person names, one receipt is really two transactions, the date is another), answer with transactions: the one or more transactions to make instead, each with its date, payee, narration and every posting, its account and its amount as it moves the account (money spent positive on its expense, negative on what paid it; each transaction's postings sum to zero). Use the chart's accounts, any of them (cards and bank accounts too), or a known split's. Keep the receipt's lines as postings with their memos, placed as you would place them. Otherwise transactions is empty: never remake a transaction without instructions that call for it.",
    "- The history is the person's own confirmed choices: follow how the same payee, and the same items, were categorized before, unless a split is clearly something else.",
    "- The reference, when there is one, sums up the person's past choices by payee (from the books they kept before and this one, recent ones weighing more): where each payee's transactions went, how often, and for how much. Use it like history: a bank's text for a payee often differs from what the old books called it (\"KROGER #123 CINCINNATI OH\" is \"Kroger\"), and a payee's amounts can tell its accounts apart.",
    "- confidence is 0 to 1: how likely the person is to accept your accounts unchanged.",
    '- reason is one short sentence the person sees ("Jewel-Osco is a grocery store; eggs and milk are groceries").',
  ];
  if (input.creation)
    lines.push(
      `- You may propose new accounts in new_accounts and use them: full names under Expenses or Income, each part capitalized, words joined by hyphens ("Expenses:Food:Coffee-Shops"), placed where they fit in the chart's hierarchy. ${EAGERNESS[input.creation.eagerness]}`
    );
  else lines.push("- Use only accounts in the chart; new_accounts stays empty.");
  if (input.tags?.length) lines.push(...TAGS_INSTRUCTIONS);
  else lines.push("- Leave tags empty.");
  if (input.guidance) lines.push("", `The person's guidance on accounts: ${input.guidance}`);
  return lines.join("\n");
}

function chartText(input: CategorizeInput): string {
  return [
    "The chart of accounts (leaves you may choose):",
    ...input.accounts.map(
      (a) =>
        `${a.name} (${a.type ?? "?"}${a.display_name ? `, "${a.display_name}"` : ""})${a.description ? `: ${a.description}` : ""}`
    ),
  ].join("\n");
}

/** The reference's entries, a line each: `Kroger (31 times, last 2026-06-14): Expenses:Groceries
 * 94% (31, typically 85.20, 12.00 to 210.00); …`. */
export function referenceText(reference: PayeeReference[]): string {
  const range = (a: PayeeReference["accounts"][number]) =>
    a.typical === null
      ? ""
      : `, typically ${a.typical}${a.low !== a.high ? `, ${a.low} to ${a.high}` : ""}`;
  return [
    "The reference for payees like these (where their transactions went before):",
    ...reference.map(
      (r) =>
        `${r.payee} (${r.seen} times, last ${r.last}): ${r.accounts
          .map((a) => `${a.account} ${Math.round(a.share * 100)}% (${a.seen}${range(a)})`)
          .join("; ")}`
    ),
  ].join("\n");
}

function receiptBlock({ data, media_type }: ReceiptFile): Anthropic.Beta.BetaContentBlockParam {
  if (media_type === "application/pdf")
    return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  if (IMAGES.includes(media_type as ImageType))
    return { type: "image", source: { type: "base64", media_type: media_type as ImageType, data } };
  throw new ReadFailed(`it has to be an image or a PDF, not ${media_type}`);
}

/** What went wrong calling Claude, for the person who'll read it in review or on the AI page:
 * the API's own words where they help. */
export function failure(error: unknown, model: string): ReadFailed {
  if (error instanceof Anthropic.APIConnectionError)
    return new ReadFailed("Claude couldn't be reached (is this server online?)");
  if (error instanceof Anthropic.AuthenticationError)
    return new ReadFailed("Claude didn't accept the book's API key");
  if (error instanceof Anthropic.APIError) {
    const said = (error.error as { error?: { message?: string } } | undefined)?.error?.message;
    if (said && /credit balance/i.test(said))
      return new ReadFailed(
        "the Anthropic account has no credit left: add some in the Claude Console (Billing)"
      );
    if (error instanceof Anthropic.RateLimitError)
      return new ReadFailed("Claude is busy (rate limited): try again shortly");
    if (error instanceof Anthropic.PermissionDeniedError)
      return new ReadFailed(`the book's API key can't use ${model}${said ? `: ${said}` : ""}`);
    if (error instanceof Anthropic.NotFoundError)
      return new ReadFailed(`Claude has no model called ${model}`);
    if (error.status === 529 || error.type === "overloaded_error")
      return new ReadFailed("Claude is overloaded: try again shortly");
    return new ReadFailed(
      `Claude couldn't answer (${error.status ?? "no status"}${said ? `: ${said}` : ""})`
    );
  }
  return new ReadFailed("Claude couldn't be reached");
}

/** One request, its answer parsed (not yet checked); every way it can fail is ReadFailed.
 * What it cost goes to `meter` once it's answered, whatever the answer (a refusal costs too). */
async function ask(
  client: Client,
  params: Params,
  meter?: Meter
): Promise<{ message: Anthropic.Beta.BetaMessage; answer: unknown }> {
  let message: Anthropic.Beta.BetaMessage;
  try {
    message = await client.beta.messages.stream(params).finalMessage();
  } catch (error) {
    throw failure(error, params.model);
  }
  if (message.usage)
    for (const call of callsOf(message.model ?? params.model, message.usage as Usage))
      meter?.(call);
  if (message.stop_reason === "refusal") throw new ReadFailed("Claude declined");
  if (message.stop_reason === "max_tokens") throw new ReadFailed("the answer ran too long");
  // The last text: a model that declined mid-answer leaves its partial text before the
  // fallback's (`fallbacks: "default"`).
  const text = message.content.findLast((b) => b.type === "text");
  if (!text || text.type !== "text") throw new ReadFailed("Claude gave no answer");
  try {
    return { message, answer: JSON.parse(text.text) };
  } catch {
    throw new ReadFailed("Claude's answer wasn't JSON");
  }
}

const soFar = (receipts: (string | null)[]) =>
  receipts.length
    ? `Receipts so far: ${receipts.map((payee, i) => `${i + 1} (${payee ?? "no payee"})`).join(", ")}.`
    : "No receipts so far.";

/** Reading a batch as one conversation: each earlier file, then what was read from it, then
 * the file to read now. The conversation so far is cached, so each file reads it from there. */
export function readingConversation(input: ExtractIn): Anthropic.Beta.BetaMessageParam[] {
  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  const last = input.files.length - 1;
  input.files.forEach((file, i) => {
    const before = numbered(input.earlier.slice(0, i));
    messages.push({
      role: "user",
      content: [
        ...(i === 0
          ? [
              {
                type: "text" as const,
                text: `Today is ${input.today}, and the book's currency is ${input.currency}.`,
              },
            ]
          : []),
        { type: "text", text: `File ${i + 1}:` },
        receiptBlock(file),
        {
          type: "text",
          text: `${soFar(before)} Report the receipts file ${i + 1} begins or carries on.`,
          ...(i === last ? { cache_control: { type: "ephemeral" as const } } : {}),
        },
      ],
    });
    if (i < last)
      messages.push({
        role: "assistant",
        content: JSON.stringify(input.earlier[i] ?? { receipts: [] }),
      });
  });
  return messages;
}

export function claude({ extractModel, categorizeModel, client }: ClaudeOptions): Provider {
  const connect = (credential: string | null): Client => {
    if (!credential) throw new ReadFailed("the book has no Claude API key");
    return client ? client(credential) : new Anthropic({ apiKey: credential });
  };
  return {
    name: "claude",

    async extract(
      input: ExtractIn,
      credential: string | null,
      meter?: Meter
    ): Promise<ExtractStep> {
      const api = connect(credential);
      const messages = readingConversation(input);
      const request = (): Params => ({
        model: extractModel,
        max_tokens: 32000,
        thinking: { type: "adaptive" },
        system: [{ type: "text", text: EXTRACT_SYSTEM, cache_control: { type: "ephemeral" } }],
        output_config: { format: { type: "json_schema", schema: RECEIPTS_JSON_SCHEMA } },
        messages,
      });
      const checking = { receipts: numbered(input.earlier).length };
      const first = await ask(api, request(), meter);
      const step = checkedStep(first.answer, checking);
      const off = step.receipts.flatMap((r) =>
        r.difference === null
          ? []
          : [`${r.payee ?? "a receipt"}'s lines add up to ${sumOf(r)}, but its total is ${r.total}`]
      );
      if (!off.length) return step;
      // A second look, in the same conversation: its answer as it gave it (thinking and all),
      // then what didn't add up.
      messages.push(
        {
          role: "assistant",
          content: first.message.content as Anthropic.Beta.BetaContentBlockParam[],
        },
        {
          role: "user",
          content: `These don't add up: ${off.join("; ")}. Look again: find the line you missed or misread (or the total, if that's what's wrong), and answer again in full for this file.`,
        }
      );
      try {
        return checkedStep((await ask(api, request(), meter)).answer, checking);
      } catch {
        return step; // the first answer, saying how far off each is
      }
    },

    async categorize(
      input: CategorizeInput,
      credential: string | null,
      meter?: Meter
    ): Promise<CategorizeOut> {
      const api = connect(credential);
      const fallbacks = FALLBACKS.test(categorizeModel)
        ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
        : {};
      const { answer } = await ask(
        api,
        {
          model: categorizeModel,
          max_tokens: 32000,
          thinking: { type: "adaptive" },
          ...fallbacks,
          system: [
            { type: "text", text: categorizeSystem(input) },
            { type: "text", text: chartText(input), cache_control: { type: "ephemeral" } },
          ],
          output_config: { format: { type: "json_schema", schema: PROPOSALS_JSON_SCHEMA } },
          messages: [
            {
              role: "user",
              content: [
                `Amounts are in ${input.currency}.`,
                `The transactions to categorize:\n${JSON.stringify(input.transactions)}`,
                input.history.length
                  ? `The book's history that bears on them (confirmed: the person's own choices):\n${JSON.stringify(input.history)}`
                  : "The book has no history that bears on them.",
                ...(input.reference?.length ? [referenceText(input.reference)] : []),
                ...(input.tags?.length
                  ? [
                      `The tags you may use (how many transactions have each, its first and last dates):\n${JSON.stringify(input.tags)}`,
                    ]
                  : []),
              ].join("\n\n"),
            },
          ],
        } as Params,
        meter
      );
      return checkedProposals(answer);
    },

    async loanTable(
      input: LoanTableIn,
      credential: string | null,
      meter?: Meter
    ): Promise<LoanTableFacts> {
      const api = connect(credential);
      const { answer } = await ask(
        api,
        {
          model: extractModel,
          max_tokens: 64000,
          thinking: { type: "adaptive" },
          system: [{ type: "text", text: LOAN_TABLE_SYSTEM, cache_control: { type: "ephemeral" } }],
          output_config: {
            effort: "medium",
            format: { type: "json_schema", schema: LOAN_TABLE_JSON_SCHEMA },
          },
          messages: [
            {
              role: "user",
              content: [
                receiptBlock(input.file),
                {
                  type: "text",
                  text: `The book's currency is ${input.currency}. Transcribe this amortization schedule: every payment.`,
                },
              ],
            },
          ],
        } as Params,
        meter
      );
      return checkedLoanTable(answer);
    },

    async chat(
      input: ChatInput,
      credential: string | null,
      meter: Meter,
      onText: (text: string) => void,
      signal?: AbortSignal
    ): Promise<ChatAnswer> {
      const api = connect(credential);
      const { model } = input;
      const fallback = FALLBACKS.test(model);
      const messages = cachedThrough(
        SYSTEM_MESSAGES.test(model)
          ? (input.messages as Message[])
          : systemAsContext(input.messages as Message[])
      );
      // The tool list, then the system prompt: the same in every chat, cached once.
      const tools = input.tools.map((t, i) =>
        i === input.tools.length - 1 ? { ...t, cache_control: { type: "ephemeral" } } : t
      );
      const params = {
        model,
        max_tokens: 32000,
        thinking: { type: "adaptive" },
        betas: ["compact-2026-01-12", ...(fallback ? ["server-side-fallback-2026-07-01"] : [])],
        ...(fallback ? { fallbacks: "default" } : {}),
        context_management: { edits: [{ type: "compact_20260112" }] },
        system: [{ type: "text", text: input.system, cache_control: { type: "ephemeral" } }],
        tools,
        messages,
      } as unknown as Params;
      let message: Anthropic.Beta.BetaMessage;
      try {
        const stream = api.beta.messages.stream(params, { signal });
        stream.on("text", (text: string) => onText(text));
        message = await stream.finalMessage();
      } catch (error) {
        if (signal?.aborted) throw new ReadFailed("stopped");
        throw failure(error, model);
      }
      if (message.usage)
        for (const call of callsOf(message.model ?? model, message.usage as Usage)) meter(call);
      return {
        content: message.content as unknown[],
        stop_reason: message.stop_reason ?? null,
        model: message.model ?? model,
      };
    },
  };
}
