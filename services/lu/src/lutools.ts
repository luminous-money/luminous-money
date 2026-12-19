/**
 * Lu's own tools, beside the shared ones (`@luminous-money/tools`): what only an assistant in
 * the app does. Blocks the panel draws (`show_*`, `ask`), the chat's working set, memories,
 * skills, routines, the chat's title, and files sent to it. None needs a skill loaded first.
 */
import {
  BOOK,
  ACCOUNT,
  ApiError,
  bool,
  int,
  obj,
  oneOf,
  str,
  strs,
  type Context,
  type JsonSchema,
} from "@luminous-money/tools";

import {
  EVENTS,
  ITEM_KINDS,
  StaleVersion,
  type Chat,
  type EventName,
  type Item,
  type ItemIn,
  type LuDb,
  type Routine,
  type Schedule,
} from "./db.js";
import { KINDS, type Files } from "./files.js";
import { nextRun, scheduleProblem } from "./schedule.js";

export type Role = "owner" | "manage" | "write" | "read";
const RANKS: Role[] = ["read", "write", "manage", "owner"];
export const atLeast = (role: Role | null, need: Role) =>
  role !== null && RANKS.indexOf(role) >= RANKS.indexOf(need);

/** A block the panel draws in the chat. */
export type Block =
  | {
      type: "transactions";
      book: string;
      title: string | null;
      ids: string[] | null;
      filter: { q?: string; tags?: string[]; accounts?: string[] } | null;
    }
  | { type: "accounts"; book: string; accounts: string[] }
  | { type: "budgets"; book: string; funds: string[] | null }
  | { type: "goals"; book: string; funds: string[] | null }
  | { type: "ask"; question: string; choices: string[] };

/** What Lu's own tools work with, beyond the shared tools' services. */
export type LuContext = Context & {
  db: LuDb;
  user: string;
  chat: Chat;
  files: Files;
  /** Draw a block in the chat. */
  block: (block: Block) => void;
  /** Say the working set changed (shown in the chat). */
  itemsChanged: (change: { added: Item[]; removed: Item[] }) => void;
  /** The person's role in a book, or null if they're not in it. */
  roleIn: (book: string) => Promise<Role | null>;
  /** Start a routine's run now. */
  runRoutine: (routine: Routine, trigger: unknown) => Promise<Chat | null>;
  /** End the turn after these tools (a question asked). */
  endTurn: () => void;
};

export type LuTool = {
  name: string;
  description: string;
  input: Record<string, JsonSchema>;
  required?: string[];
  /** Whether it changes anything (a line under the answer says what). */
  write?: boolean;
  summarize?: (args: Record<string, unknown>, result: unknown) => string;
  run: (ctx: LuContext, args: Record<string, unknown>) => Promise<unknown>;
};

const FILE = str("A file's ID, as the person's message gives it (`file_id`).");
const SCOPE = oneOf(
  ["me", "book"],
  "The person's own (every book), or a book's (all its members)."
);

/** A refusal, said as the API would. */
const refuse = (status: number, detail: string) => new ApiError(status, detail);

/** May the person change (or, `need` read, see) what's a book's, or their own (book null)? */
async function mayIn(ctx: LuContext, book: string | null, need: Role) {
  if (!book) return;
  const role = await ctx.roleIn(book);
  if (!role) throw refuse(404, "no such book");
  if (!atLeast(role, need)) throw refuse(403, "you can see this book, but not change it");
}

/** A memory, skill or routine the person may change: their own, or a book's they can write. */
async function mine<T extends { user_id: string; book_id: string | null }>(
  ctx: LuContext,
  found: T | undefined
): Promise<T> {
  if (!found) throw refuse(404, "not found");
  if (found.book_id) await mayIn(ctx, found.book_id, "write");
  else if (found.user_id !== ctx.user) throw refuse(404, "not found");
  return found;
}

/** The books the person is in (`read_books` through the ledger). */
async function booksOf(ctx: LuContext): Promise<{ id: string; name: string }[]> {
  return (await ctx.ledger.get("/books")) as { id: string; name: string }[];
}

const stale = <T>(work: () => T): T => {
  try {
    return work();
  } catch (error) {
    if (error instanceof StaleVersion) throw refuse(409, error.message);
    throw error;
  }
};

/** A file of the person's, with its bytes. */
function fileOf(ctx: LuContext, id: unknown) {
  const found = typeof id === "string" ? ctx.db.file(ctx.user, id) : undefined;
  if (!found) throw refuse(404, "no such file: use a file_id from the person's message");
  return { ...found, bytes: ctx.files.read(found.id) };
}

const form = (
  fields: Record<string, string | null | undefined>,
  file: ReturnType<typeof fileOf>
) => {
  const body = new FormData();
  body.set("file", new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
  for (const [key, value] of Object.entries(fields))
    if (value !== undefined && value !== null && value !== "") body.set(key, value);
  return body;
};

const ROUTINE_FIELDS: Record<string, JsonSchema> = {
  name: str("What it's called."),
  prompt: str("What Lu does when it runs, as you'd ask it in a chat."),
  book: { ...BOOK, description: "The book it's for (its events are this book's); omit for none." },
  schedule: obj(
    {
      every: oneOf(["day", "week", "month"], "How often."),
      at: str("The local time, HH:MM (24-hour)."),
      weekday: int("For weekly: 0 Sunday … 6 Saturday."),
      day: int("For monthly: the day, 1 to 28."),
      zone: str("An IANA time zone; the book's by default."),
    },
    ["every", "at"],
    "When it runs by itself; null for never."
  ),
  events: {
    type: "array",
    items: { type: "string", enum: [...EVENTS] },
    description:
      "What it runs after: sync (a bank sync or import brought transactions), receipt (one was " +
      "captured), review (the review queue passed 25), budget (a budget passed its target or " +
      "its amount), month (a month began).",
  },
  max_usd: { type: "number", description: "The most one run may cost (default 0.50)." },
};

export const LU_TOOLS: LuTool[] = [
  // Blocks

  {
    name: "show_transactions",
    description:
      "Show transactions in the chat, as the app's own scrollable list: by `ids`, or by a filter " +
      "(search words `q`, `tags`, `accounts`: the transactions with every tag, in any account " +
      "given or under one). The person can open them, or add them to the working set.",
    input: {
      book: BOOK,
      ids: strs("Transactions' IDs."),
      q: str("Search words: payee, narration or a memo has every one."),
      tags: strs("Tags, without #."),
      accounts: strs("Accounts (or nodes, for everything under them)."),
      title: str("A heading for the list."),
    },
    required: ["book"],
    run: async (ctx, { book, ids, q, tags, accounts, title }) => {
      const list = Array.isArray(ids) ? (ids as string[]) : null;
      const filter =
        q || (Array.isArray(tags) && tags.length) || (Array.isArray(accounts) && accounts.length)
          ? {
              ...(q ? { q: String(q) } : {}),
              ...(Array.isArray(tags) && tags.length ? { tags: tags as string[] } : {}),
              ...(Array.isArray(accounts) && accounts.length
                ? { accounts: accounts as string[] }
                : {}),
            }
          : null;
      if (!list && !filter) throw refuse(422, "give ids, or a filter");
      ctx.block({
        type: "transactions",
        book: String(book),
        title: title ? String(title) : null,
        ids: list,
        filter,
      });
      return list ? `Shown: ${list.length} transactions.` : "Shown.";
    },
  },
  {
    name: "show_accounts",
    description:
      "Show accounts in the chat with their balances (the app's rows), to open with a tap.",
    input: { book: BOOK, accounts: strs("Accounts' full names.") },
    required: ["book", "accounts"],
    run: async (ctx, { book, accounts }) => {
      ctx.block({ type: "accounts", book: String(book), accounts: accounts as string[] });
      return "Shown.";
    },
  },
  {
    name: "show_budgets",
    description:
      "Show budgets in the chat with their bars (spent, left, the target), as the Budgets page " +
      "does: the ones named, or all.",
    input: { book: BOOK, funds: strs("Budgets' names; omit for all.") },
    required: ["book"],
    run: async (ctx, { book, funds }) => {
      ctx.block({ type: "budgets", book: String(book), funds: (funds as string[]) ?? null });
      return "Shown.";
    },
  },
  {
    name: "show_goals",
    description:
      "Show goals in the chat with what they hold, as the Goals page does: the ones named, or all.",
    input: { book: BOOK, funds: strs("Goals' names; omit for all.") },
    required: ["book"],
    run: async (ctx, { book, funds }) => {
      ctx.block({ type: "goals", book: String(book), funds: (funds as string[]) ?? null });
      return "Shown.";
    },
  },
  {
    name: "ask",
    description:
      "Ask the person a question with buttons for its answers (2 to 6 short ones), when you need " +
      "to know which before you act. Their tap comes back as their next message. End your turn " +
      "after it. Not for confirming a change: when you know what they want, do it.",
    input: { question: str("The question."), choices: strs("The answers to offer.") },
    required: ["question", "choices"],
    run: async (ctx, { question, choices }) => {
      const list = (Array.isArray(choices) ? choices : []).map(String).filter(Boolean).slice(0, 6);
      if (list.length < 2) throw refuse(422, "offer at least two answers");
      ctx.block({ type: "ask", question: String(question), choices: list });
      ctx.endTurn();
      return "Asked. End your turn now: the answer comes as their next message.";
    },
  },

  // The working set

  {
    name: "read_working_set",
    description:
      "The chat's working set: what it's about, each item with its ID (#), kind, book and reference.",
    input: { kind: oneOf([...ITEM_KINDS], "Only items of this kind.") },
    run: async (ctx, { kind }) => ctx.db.items(ctx.chat.id).filter((i) => !kind || i.kind === kind),
  },
  {
    name: "write_working_set",
    description:
      "Add to the chat's working set (it's shown to the person, who can remove items), or " +
      "remove items by their #. A transaction's ref is its ID; an account's, budget's or goal's " +
      "its name; a filter's data is { q?, tags?, accounts? }.",
    input: {
      add: {
        type: "array",
        items: obj(
          {
            kind: oneOf([...ITEM_KINDS], "What it is."),
            book: BOOK,
            ref: str("Its ID or name."),
            label: str("How it's shown: a payee and amount, an account's name…"),
            data: obj({}, [], "A filter's or a report's parameters."),
          },
          ["kind", "book", "ref", "label"]
        ),
      },
      remove: { type: "array", items: { type: "integer" }, description: "Items' #s." },
    },
    write: true,
    summarize: (args) => {
      const added = Array.isArray(args.add) ? args.add.length : 0;
      const removed = Array.isArray(args.remove) ? args.remove.length : 0;
      return [added && `Added ${added} to the working set`, removed && `Removed ${removed} from it`]
        .filter(Boolean)
        .join("; ");
    },
    run: async (ctx, { add, remove }) => {
      const adding = (Array.isArray(add) ? add : []) as ItemIn[];
      for (const item of adding) {
        if (!ITEM_KINDS.includes(item.kind))
          throw refuse(422, `an item is one of ${ITEM_KINDS.join(", ")}`);
        await mayIn(ctx, item.book, "read");
      }
      const added = ctx.db.addItems(ctx.chat.id, adding, "lu");
      const removed = ctx.db.removeItems(
        ctx.chat.id,
        (Array.isArray(remove) ? remove : []).map(Number)
      );
      if (added.length || removed.length) ctx.itemsChanged({ added, removed });
      return ctx.db.items(ctx.chat.id);
    },
  },

  // Memories

  {
    name: "read_memories",
    description:
      "Memories: the person's own, and their books' (or only one book's), each with its ID.",
    input: { book: { ...BOOK, description: "Only the person's and this book's." } },
    run: async (ctx, { book }) => {
      const books = book ? [String(book)] : (await booksOf(ctx)).map((b) => b.id);
      if (book) await mayIn(ctx, String(book), "read");
      return ctx.db.memories(ctx.user, books);
    },
  },
  {
    name: "write_remember",
    description:
      "Save a memory: a short, lasting fact that helps later chats. `me`: the person's own " +
      "(follows them to every book); `book`: the book's, read by everyone in it and by its AI's " +
      "categorizing. Say so in your answer.",
    input: { scope: SCOPE, book: BOOK, text: str("The memory, one or two plain sentences.") },
    required: ["scope", "text"],
    write: true,
    summarize: (args) =>
      `Remembered${args.scope === "book" ? " for the book" : ""}: ${String(args.text).slice(0, 120)}`,
    run: async (ctx, { scope, book, text }) => {
      if (typeof text !== "string" || !text.trim()) throw refuse(422, "say what to remember");
      const bookId = scope === "book" ? String(book ?? "") : null;
      if (scope === "book") {
        if (!bookId) throw refuse(422, "a book's memory names its book");
        await mayIn(ctx, bookId, "write");
      }
      return ctx.db.addMemory({
        user_id: ctx.user,
        book_id: bookId,
        text: text.slice(0, 1000),
        source: ctx.chat.operation === "reflect" ? "reflect" : "lu",
        chat_id: ctx.chat.id,
      });
    },
  },
  {
    name: "write_edit_memory",
    description: "Change a memory's text, against its `updated_at`.",
    input: { id: str("The memory's ID."), text: str("Its new text."), updated_at: str("As read.") },
    required: ["id", "text", "updated_at"],
    write: true,
    summarize: (args) => `Changed a memory: ${String(args.text).slice(0, 120)}`,
    run: async (ctx, { id, text, updated_at }) => {
      await mine(ctx, ctx.db.memory(String(id)));
      return stale(() => ctx.db.editMemory(String(id), String(text), String(updated_at)));
    },
  },
  {
    name: "delete_memory",
    description: "Forget a memory.",
    input: { id: str("The memory's ID.") },
    required: ["id"],
    write: true,
    summarize: () => "Forgot a memory",
    run: async (ctx, { id }) => {
      await mine(ctx, ctx.db.memory(String(id)));
      ctx.db.deleteMemory(String(id));
      return null;
    },
  },

  // Skills

  {
    name: "read_skills",
    description: "The person's own skills and their books', with their instructions.",
    input: {},
    run: async (ctx) =>
      ctx.db.skills(
        ctx.user,
        (await booksOf(ctx)).map((b) => b.id)
      ),
  },
  {
    name: "write_add_skill",
    description:
      'Save a skill: instructions for a task Lu does now and then ("Month-end close"), loaded ' +
      "by name. `me`: the person's own; `book`: the book's, for everyone in it.",
    input: {
      scope: SCOPE,
      book: BOOK,
      name: str("A short name, lowercase with hyphens: month-end-close."),
      description: str("One line: what it's for, when to load it."),
      body: str("The instructions, in Markdown."),
    },
    required: ["scope", "name", "description", "body"],
    write: true,
    summarize: (args) => `Saved the skill ${String(args.name)}`,
    run: async (ctx, { scope, book, name, description, body }) => {
      const slug = String(name ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      if (!slug) throw refuse(422, "a skill has a name");
      const bookId = scope === "book" ? String(book ?? "") : null;
      if (scope === "book") {
        if (!bookId) throw refuse(422, "a book's skill names its book");
        await mayIn(ctx, bookId, "write");
      }
      return ctx.db.addSkill({
        user_id: ctx.user,
        book_id: bookId,
        name: slug,
        description: String(description).slice(0, 300),
        body: String(body).slice(0, 20_000),
      });
    },
  },
  {
    name: "write_edit_skill",
    description: "Change a skill (only what's given), against its `updated_at`.",
    input: {
      id: str("The skill's ID."),
      name: str("Its new name."),
      description: str("Its new description."),
      body: str("Its new instructions."),
      updated_at: str("As read."),
    },
    required: ["id", "updated_at"],
    write: true,
    summarize: () => "Changed a skill",
    run: async (ctx, { id, updated_at, ...patch }) => {
      await mine(ctx, ctx.db.skill(String(id)));
      return stale(() =>
        ctx.db.editSkill(String(id), {
          updated_at: String(updated_at),
          ...(patch.name ? { name: String(patch.name) } : {}),
          ...(patch.description ? { description: String(patch.description) } : {}),
          ...(patch.body ? { body: String(patch.body) } : {}),
        })
      );
    },
  },
  {
    name: "delete_skill",
    description: "Delete a skill.",
    input: { id: str("The skill's ID.") },
    required: ["id"],
    write: true,
    summarize: () => "Deleted a skill",
    run: async (ctx, { id }) => {
      await mine(ctx, ctx.db.skill(String(id)));
      ctx.db.deleteSkill(String(id));
      return null;
    },
  },

  // Routines

  {
    name: "read_routines",
    description:
      "The person's routines: each one's prompt, book, schedule, events, ceiling, and when it last ran.",
    input: {},
    run: async (ctx) => ctx.db.routines(ctx.user),
  },
  {
    name: "write_add_routine",
    description:
      "Save a routine: a prompt Lu runs by hand, on a schedule, or after events. Each run is a " +
      "chat, and its outcome is shown to the person.",
    input: ROUTINE_FIELDS,
    required: ["name", "prompt"],
    write: true,
    summarize: (args) => `Saved the routine ${String(args.name)}`,
    run: async (ctx, args) => {
      const routine = await routineIn(ctx, args);
      return ctx.db.addRoutine(
        { ...routine, user_id: ctx.user },
        routine.schedule ? nextRun(routine.schedule, new Date()) : null
      );
    },
  },
  {
    name: "write_edit_routine",
    description:
      "Change a routine (only what's given; `paused` to pause or resume it), against its `updated_at`.",
    input: {
      id: str("The routine's ID."),
      ...ROUTINE_FIELDS,
      paused: bool("Paused."),
      updated_at: str("As read."),
    },
    required: ["id", "updated_at"],
    write: true,
    summarize: () => "Changed a routine",
    run: async (ctx, { id, updated_at, paused, ...args }) => {
      const current = ctx.db.routine(String(id));
      if (!current || current.user_id !== ctx.user) throw refuse(404, "not found");
      const changes = await routineIn(ctx, { ...current, book: current.book_id, ...args }, true);
      return stale(() =>
        ctx.db.editRoutine(
          String(id),
          {
            ...changes,
            ...(typeof paused === "boolean" ? { paused } : {}),
            updated_at: String(updated_at),
          },
          (r) => (r.schedule && !r.paused ? nextRun(r.schedule, new Date()) : null)
        )
      );
    },
  },
  {
    name: "write_run_routine",
    description: "Run a routine now (its run is a chat of its own; this one goes on).",
    input: { id: str("The routine's ID.") },
    required: ["id"],
    write: true,
    summarize: () => "Started a routine's run",
    run: async (ctx, { id }) => {
      const routine = ctx.db.routine(String(id));
      if (!routine || routine.user_id !== ctx.user) throw refuse(404, "not found");
      const run = await ctx.runRoutine(routine, { kind: "hand" });
      return run ? { chat: run.id, title: run.title } : "It didn't start.";
    },
  },
  {
    name: "delete_routine",
    description: "Delete a routine (its runs stay, as chats).",
    input: { id: str("The routine's ID.") },
    required: ["id"],
    write: true,
    summarize: () => "Deleted a routine",
    run: async (ctx, { id }) => {
      const routine = ctx.db.routine(String(id));
      if (!routine || routine.user_id !== ctx.user) throw refuse(404, "not found");
      ctx.db.deleteRoutine(routine.id);
      return null;
    },
  },

  // The chat

  {
    name: "write_title",
    description: "Name this chat (a few words), so the person can find it later.",
    input: { title: str("The chat's name.") },
    required: ["title"],
    run: async (ctx, { title }) => {
      ctx.db.retitle(ctx.chat.id, String(title));
      return null;
    },
  },

  // Files

  {
    name: "write_capture_receipt",
    description:
      "Make transactions from receipts the person sent (photos or PDFs), as Capture receipt " +
      "does: the files read in order by the book's AI if it has one set up (a photo may hold " +
      "several receipts, a long one may span photos), each receipt staged for review with its " +
      "files attached, each payment read into the bank's copy if that's already here. It takes " +
      "a minute or more; what it made is in its answer. If the AI fails, the batch waits in the " +
      "person's notifications to be tried again (its files are kept).",
    input: {
      book: BOOK,
      files: {
        type: "array",
        items: FILE,
        description: 'The files\' IDs, in order: the prompt can say "the 2nd".',
      },
      prompt: str(
        "What the person said about them, for the categorizer: which card paid, what to leave out, which file is which."
      ),
      account: { ...ACCOUNT, description: "The account that paid, if nothing else says." },
    },
    required: ["book", "files"],
    write: true,
    summarize: (args) =>
      Array.isArray(args.files) && args.files.length > 1
        ? `Captured ${args.files.length} receipts`
        : "Captured a receipt",
    run: async (ctx, { book, files, prompt, account }) => {
      const found = (Array.isArray(files) ? files : [files]).map((id) => fileOf(ctx, id));
      if (!found.length) throw refuse(422, "send at least one file");
      if (found.some((f) => KINDS[f.type]?.what === "text"))
        throw refuse(422, "a receipt is a photo or a PDF");
      const body = new FormData();
      for (const f of found)
        body.append("file", new Blob([new Uint8Array(f.bytes)], { type: f.type }), f.name);
      if (typeof prompt === "string" && prompt.trim()) body.set("prompt", prompt.trim());
      if (typeof account === "string" && account) body.set("account", account);
      return ctx.app.post(`/books/${encodeURIComponent(String(book))}/receipts`, body);
    },
  },
  {
    name: "write_import_file",
    description:
      "Import a bank's file (CSV) the person sent into an account, as Import does: its rows " +
      "staged for review, matched to transactions already here.",
    input: { book: BOOK, account: ACCOUNT, file: FILE },
    required: ["book", "account", "file"],
    write: true,
    summarize: (args) => `Imported a file into ${String(args.account)}`,
    run: async (ctx, { book, account, file }) => {
      const found = fileOf(ctx, file);
      if (KINDS[found.type]?.what !== "text") throw refuse(422, "an import is a bank's CSV");
      return ctx.app.post(
        `/books/${encodeURIComponent(String(book))}/imports`,
        form({ account: String(account) }, found)
      );
    },
  },
  {
    name: "write_attach_file",
    description: "Attach a file the person sent to a transaction (a receipt, an invoice).",
    input: { book: BOOK, transaction: str("The transaction's ID."), file: FILE },
    required: ["book", "transaction", "file"],
    write: true,
    summarize: () => "Attached a file",
    run: async (ctx, { book, transaction, file }) => {
      const found = fileOf(ctx, file);
      return ctx.app.post(
        `/books/${encodeURIComponent(String(book))}/transactions/${encodeURIComponent(String(transaction))}/attachments`,
        new Blob([new Uint8Array(found.bytes)], { type: found.type }),
        { filename: found.name },
        { "content-type": found.type }
      );
    },
  },
];

/** A routine's fields, checked; the person must be in its book. */
async function routineIn(
  ctx: LuContext,
  args: Record<string, unknown>,
  partial = false
): Promise<Pick<Routine, "book_id" | "name" | "prompt" | "schedule" | "events" | "max_usd">> {
  const name = String(args.name ?? "").trim();
  const prompt = String(args.prompt ?? "").trim();
  if (!partial && (!name || !prompt)) throw refuse(422, "a routine has a name and a prompt");
  const book = args.book ? String(args.book) : null;
  if (book) await mayIn(ctx, book, "read");
  let schedule = (args.schedule ?? null) as Schedule | null;
  if (schedule) {
    const problem = scheduleProblem(schedule);
    if (problem) throw refuse(422, problem);
    if (!schedule.zone && book) {
      const settings = (await ctx.app
        .get(`/books/${encodeURIComponent(book)}/settings`)
        .catch(() => null)) as { time_zone?: string | null } | null;
      if (settings?.time_zone) schedule = { ...schedule, zone: settings.time_zone };
    }
  }
  const events = (Array.isArray(args.events) ? args.events : []).map(String) as EventName[];
  if (events.some((e) => !EVENTS.includes(e)))
    throw refuse(422, `a routine's events are among ${EVENTS.join(", ")}`);
  if (events.length && !book) throw refuse(422, "a routine that runs after events names its book");
  const max = args.max_usd === undefined ? 0.5 : Number(args.max_usd);
  if (!(max > 0 && max <= 20)) throw refuse(422, "a run's ceiling is more than $0 and at most $20");
  return { book_id: book, name, prompt, schedule, events, max_usd: max };
}
