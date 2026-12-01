/**
 * The fake provider (test stacks only): answers without a model, so everything around reading
 * and categorizing can be exercised end to end.
 *
 * - **Extract:** "Fake Store", today, 12.34 charged to the Visa ending 4242, in two lines that
 *   add up to it.
 * - **Categorize:** every split to the chart's first expense account that isn't uncategorized
 *   (with account creation on, the first split to `Expenses:Fake-Store`, proposed to open), and
 *   that account as the fallback. A transaction whose payee or narration contains a reference
 *   entry's payee (ignoring case) goes to that entry's most usual account instead, with "From
 *   the reference" as its reason. With `hsa-fsa-eligible` offered, a split whose memo says
 *   bandage, thermometer or first aid is tagged with it.
 * - **A loan's table:** twelve payments of a made-up $12,000 loan at 6%, first due on the 1st
 *   of next January, with $100.00 of escrow each.
 * - **A chat step of Lu's** plays the person's last message as a script, so tests can drive Lu
 *   through every part of a turn without a model:
 *   - lines `/tool <name> <JSON input>` call those tools (all in one step);
 *   - `/text <markdown>` answers exactly that (the rest of the message);
 *   - `/fail` fails, as a model that couldn't answer would;
 *   - anything else is echoed: "You said: …", with "I see: …" (the first line of the app's
 *     context that came with it: the page, if it says) and "You sent N files." when there were
 *     any.
 *   After tool results, it says what each tool answered, a line each ("<tool>: <answer>").
 * - **Cost:** each operation (or chat step) is one made-up call, `FAKE_CALL` ($0.0042), so costs
 *   can be shown and summed in tests.
 */
import type {
  CategorizeOut,
  ExtractIn,
  LoanTableFacts,
  ReceiptFacts,
} from "@luminous-money/ai-api";

import {
  ReadFailed,
  type CategorizeInput,
  type ChatAnswer,
  type ChatInput,
  type Meter,
  type Provider,
} from "./types.js";

type Message = { role: string; content: unknown };
type Block = { type: string; text?: string; id?: string; name?: string; [key: string]: unknown };
const blocksOf = (content: unknown): Block[] =>
  typeof content === "string" ? [{ type: "text", text: content }] : (content as Block[]);
const textOf = (content: unknown) =>
  blocksOf(content)
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("\n");

/** What the fake answers to a chat (see above). */
export function fakeChat(messages: Message[]): Omit<ChatAnswer, "model"> {
  const lastUser = messages.findLastIndex((m) => m.role === "user");
  const turn = messages[lastUser];
  const results = turn ? blocksOf(turn.content).filter((b) => b.type === "tool_result") : [];
  if (results.length) {
    const asked = messages.slice(0, lastUser).findLast((m) => m.role === "assistant")?.content as
      Block[] | undefined;
    const names = new Map((asked ?? []).map((b) => [b.id, b.name]));
    const lines = results.map((r) => {
      const said = Array.isArray(r.content) ? textOf(r.content) : String(r.content ?? "");
      return `${names.get(r.tool_use_id as string) ?? "a tool"}: ${r.is_error ? "couldn't: " : ""}${said.slice(0, 300)}`;
    });
    return { content: [{ type: "text", text: lines.join("\n") }], stop_reason: "end_turn" };
  }
  const said = turn ? textOf(turn.content).trim() : "";
  if (said.startsWith("/fail")) throw new ReadFailed("the fake provider failed, as asked");
  if (said.startsWith("/text "))
    return { content: [{ type: "text", text: said.slice(6) }], stop_reason: "end_turn" };
  const calls = said
    .split("\n")
    .map((line) => /^\/tool\s+(\S+)\s*(.*)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => !!m);
  if (calls.length)
    return {
      content: [
        { type: "text", text: "On it." },
        ...calls.map((m, i) => ({
          type: "tool_use",
          id: `fake_${lastUser}_${i}`,
          name: m[1],
          input: m[2] ? JSON.parse(m[2]) : {},
        })),
      ],
      stop_reason: "tool_use",
    };
  const context = messages
    .slice(lastUser + 1)
    .filter((m) => m.role === "system")
    .map((m) => {
      // The page, if the context says it; else its first line.
      const lines = textOf(m.content).split("\n");
      return lines.find((l) => / is on /.test(l)) ?? lines[0];
    })
    .join(" ");
  const files = turn
    ? blocksOf(turn.content).filter((b) => b.type === "image" || b.type === "document").length
    : 0;
  const reply = [
    `You said: ${said}`,
    ...(context ? [`I see: ${context}`] : []),
    ...(files ? [`You sent ${files} file${files === 1 ? "" : "s"}.`] : []),
  ].join("\n");
  return { content: [{ type: "text", text: reply }], stop_reason: "end_turn" };
}

export const FAKE_CARD = { brand: "visa", last_four: "4242" } as const;

export const FAKE_CALL = {
  model: "fake",
  input_tokens: 1000,
  output_tokens: 200,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  usd: 0.0042,
};

export const fake: Provider = {
  name: "fake",
  async extract(
    input: ExtractIn,
    _credential: string | null,
    meter?: Meter
  ): Promise<ReceiptFacts> {
    meter?.(FAKE_CALL);
    return {
      payee: "Fake Store",
      date: input.today,
      currency: null,
      total: "12.34",
      total_evidence: "TOTAL 12.34",
      refund: false,
      payment: { method: "card", ...FAKE_CARD },
      lines: [
        { text: "FIRST ITEM", description: "First item", amount: "6.17" },
        { text: "SECOND ITEM", description: "Second item", amount: "6.17" },
      ],
      difference: null,
      note: "Read by the fake provider",
    };
  },
  async categorize(
    input: CategorizeInput,
    _credential: string | null,
    meter?: Meter
  ): Promise<CategorizeOut> {
    meter?.(FAKE_CALL);
    const category =
      input.accounts.find((a) => a.type === "expense" && !a.name.endsWith(":Uncategorized"))
        ?.name ?? null;
    const created = input.creation ? "Expenses:Fake-Store" : null;
    const leaves = new Set(input.accounts.map((a) => a.name));
    const referenced = (text: string) =>
      input.reference?.find(
        (r) =>
          r.accounts[0] &&
          leaves.has(r.accounts[0].account) &&
          text.toLowerCase().includes(r.payee.toLowerCase())
      )?.accounts[0]!.account;
    const eligible = input.tags?.some((tag) => tag.name === "hsa-fsa-eligible");
    const tagsFor = (memo: string | null) =>
      eligible && /bandage|thermometer|first aid/i.test(memo ?? "")
        ? { tags: ["hsa-fsa-eligible"] }
        : {};
    return {
      proposals: input.transactions.map((t) => {
        const known = referenced(`${t.payee ?? ""} ${t.narration ?? ""}`);
        if (known)
          return {
            id: t.id,
            splits: t.splits.map((s) => ({ index: s.index, account: known })),
            fallback: known,
            confidence: 0.85,
            reason: "From the reference",
          };
        return {
          id: t.id,
          splits: t.splits.flatMap((s, i) => {
            const account = i === 0 && created ? created : category;
            return account ? [{ index: s.index, account, ...tagsFor(s.memo) }] : [];
          }),
          fallback: category,
          confidence: 0.8,
          reason: "The fake provider's guess",
        };
      }),
      new_accounts: created ? [created] : [],
    };
  },
  async loanTable(_input, _credential, meter?: Meter): Promise<LoanTableFacts> {
    meter?.(FAKE_CALL);
    const year = new Date().getUTCFullYear() + 1;
    const rows: LoanTableFacts["rows"] = [];
    let owed = 1200000; // cents
    const payment = 103279; // $12,000 at 6% over 12 months
    for (let n = 1; n <= 12; n++) {
      const interest = Math.round(owed * 0.005);
      const principal = n === 12 ? owed : payment - interest;
      owed -= principal;
      const money = (c: number) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}`;
      rows.push({
        number: n,
        date: `${year}-${String(n).padStart(2, "0")}-01`,
        principal: money(principal),
        interest: money(interest),
        escrow: "100.00",
        balance: money(owed),
      });
    }
    return {
      lender: "Fake Lender",
      amount: "12000.00",
      rate: "6",
      payments: 12,
      first: `${year}-01-01`,
      rows,
      note: "Read by the fake provider",
    };
  },

  async chat(
    input: ChatInput,
    _credential: string | null,
    meter: Meter,
    onText: (text: string) => void
  ): Promise<ChatAnswer> {
    const answer = fakeChat(input.messages as Message[]);
    meter(FAKE_CALL);
    // Told as it's written, a word at a time, as a model streams.
    for (const block of answer.content as Block[])
      if (block.type === "text")
        for (const word of (block.text ?? "").split(/(?<= )/)) onText(word);
    return { ...answer, model: "fake" };
  },
};
