import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import type { LuSettings } from "@luminous-money/ai-api";

import type { AiPort, StepResult } from "../src/ai.js";
import { createApi } from "../src/api.js";
import { Bus } from "../src/bus.js";
import { LuDb, type ChatEvent } from "../src/db.js";
import { Files } from "../src/files.js";
import type { Role } from "../src/lutools.js";
import { Reflect } from "../src/reflect.js";
import { Routines } from "../src/routines.js";
import { forModel, Runner, TOOL_DEFS } from "../src/runner.js";
import { nextRun } from "../src/schedule.js";

type Message = { role: string; content: unknown };
type Block = { type: string; [key: string]: unknown };
type Seen = { method: string; url: string; headers: Record<string, string>; body: unknown };

const READY: LuSettings = {
  provider: "fake",
  model: "fake",
  models: [],
  credential: { set: false, hint: null, id: null },
  limit_usd: null,
  ready: true,
  updated_at: null,
};
const COST = {
  calls: 1,
  models: ["fake"],
  input_tokens: 1,
  output_tokens: 1,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  usd: 0.01,
};

/** A model that plays scripts, as the ai service's fake does: `/tool name {json}` lines call
 * tools; after their results, it says what each answered; anything else is echoed. */
function scripted(messages: Message[]): { content: Block[]; stop_reason: string } {
  const at = messages.findLastIndex((m) => m.role === "user");
  const turn = messages[at]!;
  const blocks = (
    typeof turn.content === "string" ? [{ type: "text", text: turn.content }] : turn.content
  ) as Block[];
  const results = blocks.filter((b) => b.type === "tool_result");
  if (results.length)
    return {
      content: [
        { type: "text", text: results.map((r) => String(r.content).slice(0, 200)).join("\n") },
      ],
      stop_reason: "end_turn",
    };
  const said = blocks
    .filter((b) => b.type === "text")
    .map((b) => String(b.text))
    .join("\n");
  const calls = [...said.matchAll(/^\/tool (\S+) ?(.*)$/gm)];
  if (calls.length)
    return {
      content: calls.map((m, i) => ({
        type: "tool_use",
        id: `t${at}_${i}`,
        name: m[1],
        input: m[2] ? JSON.parse(m[2]) : {},
      })),
      stop_reason: "tool_use",
    };
  return { content: [{ type: "text", text: `You said: ${said}` }], stop_reason: "end_turn" };
}

let db: LuDb;
let seen: Seen[];
let steps: { user: string; messages: Message[]; system: string; tools: number }[];
let roles: Record<string, Role>;
let ready: Record<string, boolean>;
let runner: Runner;
let app: ReturnType<typeof createApi>;
let reflect: Reflect;
let routines: Routines;

/** The ledger and app, as Lu calls them: what each was asked, and plain answers. */
const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const headers = Object.fromEntries(
    Object.entries((init?.headers ?? {}) as Record<string, string>)
  );
  let body: unknown = init?.body;
  if (typeof body === "string") body = JSON.parse(body);
  seen.push({ method: init?.method ?? "GET", url: url.pathname + url.search, headers, body });
  const path = url.pathname;
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "content-type": "application/json" },
    });
  if (path === "/api/ledger/v1/books")
    return json(
      Object.entries(roles)
        .filter(([, r]) => r)
        .map(([id, role]) => ({ id, name: id === "b1" ? "Household" : id, role }))
    );
  const book = /^\/api\/ledger\/v1\/books\/([^/]+)$/.exec(path);
  if (book)
    return roles[book[1]!]
      ? json({ id: book[1], role: roles[book[1]!] })
      : json({ detail: "not found" }, 404);
  if (path.endsWith("/settings")) return json({ time_zone: "America/Chicago" });
  if (path.endsWith("/tags")) return json([{ name: "kitchen" }]);
  if (path.includes("/transactions") && init?.method === "POST")
    return json({ id: "tx9", postings: [] }, 201);
  return json({ ok: true });
};

const aiPort: AiPort = {
  settings: async (user) => ({ ...READY, ready: ready[user] ?? true }),
  step: async (user, input, onText): Promise<StepResult> => {
    steps.push({
      user,
      messages: input.messages as Message[],
      system: input.system,
      tools: input.tools.length,
    });
    const answer = scripted(input.messages as Message[]);
    for (const b of answer.content) if (b.type === "text") onText(String(b.text));
    return { ok: true, message: { ...answer, model: "fake" }, cost: COST };
  },
};

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "lu-"));
  db = new LuDb(join(dir, "lu.sqlite"));
  seen = [];
  steps = [];
  roles = { b1: "write", b2: "read" };
  ready = {};
  const files = new Files(join(dir, "files"));
  const bus = new Bus();
  const services = { ledgerUrl: "http://ledger", appUrl: "http://app", aiUrl: "http://ai" };
  const roleOf = async (_user: string, book: string) => roles[book] ?? null;
  runner = new Runner({ db, bus, files, ai: aiPort, services, maxSteps: 10, roleOf, fetcher });
  routines = new Routines({ db, runner, ai: aiPort, services, roleOf, fetcher });
  reflect = new Reflect({ db, runner, ai: aiPort });
  app = createApi({
    db,
    bus,
    files,
    ai: aiPort,
    runner,
    routines,
    reflect,
    services,
    roleOf,
    fetcher,
  });
});

const call = (path: string, method = "GET", body?: unknown, user = "kael") =>
  app.request(`/api/lu/v1${path}`, {
    method,
    headers: {
      "x-user-id": user,
      "x-user-name": "Kael",
      ...(body instanceof FormData ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });

const newChat = async (items?: unknown[]) =>
  (await (await call("/chats", "POST", items ? { items } : {})).json()) as {
    id: string;
    updated_at: string;
  };

/** Send a message and wait for its turn to end. */
async function say(chat: string, text: string, extra: Record<string, unknown> = {}) {
  const sent = await call(`/chats/${chat}/messages`, "POST", { text, ...extra });
  expect(sent.status).toBe(202);
  while (runner.isRunning(chat)) await new Promise((r) => setTimeout(r, 5));
}

const events = (chat: string): ChatEvent[] => db.events(chat);

describe("a turn", () => {
  it("asks the model with Lu's prompt and every tool, as the person, and keeps what it said", async () => {
    const chat = await newChat();
    await say(chat.id, "hello", {
      page: { book: "b1", title: "Budgets", path: "/books/b1/budgets" },
    });
    expect(steps).toHaveLength(1);
    expect(steps[0]!.system).toMatch(/You are Lu/);
    expect(steps[0]!.tools).toBe(TOOL_DEFS.length);
    const [person, context] = steps[0]!.messages;
    expect(person).toEqual({ role: "user", content: [{ type: "text", text: "hello" }] });
    // The app's context: one system message after the person's, with the page and the date.
    expect(context!.role).toBe("system");
    expect(context!.content).toMatch(/Kael is on Budgets/);
    expect(context!.content).toMatch(/Today is \d{4}-\d{2}-\d{2} \(America\/Chicago\)/);
    const kinds = events(chat.id).map((e) => e.kind);
    expect(kinds).toEqual(["message", "message", "turn", "message", "turn"]);
    expect(events(chat.id).at(-1)!.payload).toMatchObject({ state: "ended", cost: { usd: 0.01 } });
    // The chat's named from its first message.
    expect(db.chat("kael", chat.id)!.title).toBe("hello");
  });

  it("runs tools as the person, through Lu, and says under the answer what it changed", async () => {
    const chat = await newChat();
    await say(
      chat.id,
      '/tool write_add_transaction {"book":"b1","transaction":{"date":"2026-12-01","postings":[]}}'
    );
    const add = seen.find((s) => s.method === "POST" && s.url.includes("/transactions"))!;
    expect(add.headers["x-user-id"]).toBe("kael");
    expect(add.headers["x-acting-via"]).toBe(`lu;chat=${chat.id}`);
    const action = events(chat.id).find((e) => e.kind === "action")!;
    expect(action.payload).toMatchObject({
      line: "Added transaction",
      book: "b1",
      ref: { kind: "transaction", ref: "tx9" },
    });
    expect(db.chat("kael", chat.id)!.books).toEqual(["b1"]);
  });

  it("refuses a domain's tool until its skill is loaded (the base is loaded from the start)", async () => {
    const chat = await newChat();
    await say(chat.id, '/tool read_loans {"book":"b1"}');
    const result = (steps[1]!.messages.at(-1)!.content as Block[])[0]!;
    expect(result).toMatchObject({
      is_error: true,
      content: expect.stringMatching(/Load the loans skill/),
    });
    await say(chat.id, '/tool load_skill {"domain":"loans"}\n/tool read_loans {"book":"b1"}');
    const after = (steps.at(-1)!.messages.at(-1)!.content as Block[]).map(
      (b) => b.is_error ?? false
    );
    expect(after).toEqual([false, false]);
    // Base tools need nothing.
    await say(chat.id, '/tool read_tags {"book":"b1"}');
    expect((steps.at(-1)!.messages.at(-1)!.content as Block[])[0]!.is_error).toBeUndefined();
  });

  it("is refused without a key for Lu, and while a turn runs", async () => {
    const chat = await newChat();
    ready.kael = false;
    const refused = await call(`/chats/${chat.id}/messages`, "POST", { text: "hi" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "no-key" });
    expect(await (await call("/status")).json()).toMatchObject({ ready: false, reason: "no-key" });
  });

  it("ends the turn after asking a question with choices", async () => {
    const chat = await newChat();
    await say(chat.id, '/tool ask {"question":"Which?","choices":["Card","Checking"]}');
    expect(steps).toHaveLength(1);
    expect(events(chat.id).find((e) => e.kind === "block")!.payload).toEqual({
      type: "ask",
      question: "Which?",
      choices: ["Card", "Checking"],
    });
  });
});

describe("chats", () => {
  it("are their person's alone", async () => {
    const chat = await newChat();
    expect((await call(`/chats/${chat.id}`, "GET", undefined, "jess")).status).toBe(404);
    expect((await call(`/chats/${chat.id}/messages`, "POST", { text: "hi" }, "jess")).status).toBe(
      404
    );
    expect(await (await call("/chats", "GET", undefined, "jess")).json()).toEqual([]);
  });

  it("are renamed and archived against their version", async () => {
    const chat = await newChat();
    const renamed = await call(`/chats/${chat.id}`, "PATCH", {
      title: "October",
      updated_at: chat.updated_at,
    });
    expect(renamed.status).toBe(200);
    expect(
      (await call(`/chats/${chat.id}`, "PATCH", { archived: true, updated_at: chat.updated_at }))
        .status
    ).toBe(409);
  });
});

describe("the working set", () => {
  const T1 = { kind: "transaction", book: "b1", ref: "t1", label: "Corner Market · $38.10" };
  const T2 = { kind: "transaction", book: "b1", ref: "t2", label: "Taqueria Sol · $22.75" };

  it("starts with what was selected, and Lu is told of it, then of each change", async () => {
    const chat = await newChat([T1, T2]);
    await say(chat.id, "which were groceries?");
    expect(steps[0]!.messages[1]!.content).toMatch(/working set has 2 items[\s\S]*Corner Market/);
    const items = (await (await call(`/chats/${chat.id}`)).json()) as { items: { id: number }[] };
    await call(`/chats/${chat.id}/items/${items.items[0]!.id}`, "DELETE");
    await say(chat.id, "and now?");
    expect(steps.at(-1)!.messages.at(-1)!.content).toMatch(
      /Kael removed from the working set:[\s\S]*Corner Market/
    );
  });

  it("takes only books the person is in", async () => {
    const refused = await call("/chats", "POST", { items: [{ ...T1, book: "theirs" }] });
    expect(refused.status).toBe(404);
  });
});

describe("files", () => {
  it("are the sender's, read in as the model needs them", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array([1, 2, 3])], "receipt.jpg", { type: "image/jpeg" }));
    const file = (await (await call("/files", "POST", form)).json()) as { id: string };
    const chat = await newChat();
    await say(chat.id, "what's this?", { files: [file.id] });
    const content = steps[0]!.messages[0]!.content as Block[];
    expect(content.map((b) => b.type)).toEqual(["text", "image", "text"]);
    expect(content[1]).toMatchObject({
      source: { type: "base64", media_type: "image/jpeg", data: "AQID" },
    });
    expect((await call(`/files/${file.id}`, "GET", undefined, "jess")).status).toBe(404);
    const other = await newChat();
    expect(
      (await call(`/chats/${other.id}/messages`, "POST", { text: "x", files: ["nope"] })).status
    ).toBe(422);
  });

  it("refuse what Lu can't read", async () => {
    const form = new FormData();
    form.set(
      "file",
      new File([new Uint8Array([1])], "a.exe", { type: "application/x-msdownload" })
    );
    expect((await call("/files", "POST", form)).status).toBe(415);
  });

  it("keep their reference in the transcript, not their bytes", () => {
    const messages = [
      { role: "user", content: [{ type: "lu_file", file_id: "nope", name: "x.jpg" }] },
    ];
    expect(
      forModel(new Files(mkdtempSync(join(tmpdir(), "f-"))), db, "kael", messages)[0]!.content
    ).toEqual([
      { type: "text", text: "(File x.jpg, file_id nope:)" },
      { type: "text", text: "(A file Lu can't read: x.jpg)" },
    ]);
  });
});

describe("memories", () => {
  it("are the person's, or a book's its writers change", async () => {
    const chat = await newChat();
    await say(
      chat.id,
      '/tool write_remember {"scope":"book","book":"b1","text":"Corner Market is groceries."}'
    );
    await say(chat.id, '/tool write_remember {"scope":"book","book":"b2","text":"Nope."}');
    expect(db.bookMemories("b1").map((m) => m.text)).toEqual(["Corner Market is groceries."]);
    expect(db.bookMemories("b2")).toEqual([]);
    const listed = (await (await call("/memories")).json()) as {
      can_edit: boolean;
      book_name: string;
    }[];
    expect(listed).toMatchObject([{ book_name: "Household", can_edit: true }]);
    // Told to Lu when a chat is first in the book.
    const next = await newChat();
    await say(next.id, "hi", { page: { book: "b1", title: "Home", path: "/books/b1" } });
    expect(steps.at(-1)!.messages[1]!.content).toMatch(/Corner Market is groceries/);
  });

  it("take in a book's AI guidance once, for its categorizing", async () => {
    const ask = (guidance: string) =>
      app.request("/internal/books/b1/memories", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ guidance, user: "kael" }),
      });
    expect(await (await ask("Coffee is Dining.")).json()).toEqual({
      memories: ["Coffee is Dining."],
    });
    expect(await (await ask("Coffee is Dining.")).json()).toEqual({
      memories: ["Coffee is Dining."],
    });
  });
});

describe("routines", () => {
  it("run when their schedule says, in their time zone", () => {
    const at = nextRun(
      { every: "day", at: "08:00", zone: "America/Chicago" },
      new Date("2026-12-01T15:00:00Z")
    );
    expect(at).toBe("2026-12-02T14:00:00.000Z");
    const weekly = nextRun(
      { every: "week", at: "07:30", weekday: 1, zone: "UTC" },
      new Date("2026-12-01T00:00:00Z")
    );
    expect(weekly).toBe("2026-12-07T07:30:00.000Z");
  });

  it("run after events, gathered, as a chat of their own, and their owner is told", async () => {
    const made = await call("/routines", "POST", {
      name: "Tidy",
      prompt: "/tool read_working_set {}",
      book: "b1",
      events: ["sync"],
    });
    expect(made.status).toBe(201);
    await app.request("/internal/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ book: "b1", kind: "sync", ids: ["t1", "t2"] }),
    });
    await routines.tick(new Date(Date.now() + 60_000));
    const run = db.chats("kael").find((c) => c.operation === "routine")!;
    while (runner.isRunning(run.id)) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 5));
    expect(db.items(run.id).map((i) => i.ref)).toEqual(["t1", "t2"]);
    expect(steps[0]!.messages[0]!.content).toEqual([
      expect.objectContaining({ text: expect.stringMatching(/new transactions arrived/) }),
    ]);
    // Its writes say which routine.
    expect(db.notices("kael")).toMatchObject([
      { kind: "routine", text: "Tidy is done.", chat_id: run.id },
    ]);
  });

  it("don't run for an owner who left the book", async () => {
    await call("/routines", "POST", { name: "Tidy", prompt: "x", book: "b1", events: ["receipt"] });
    roles.b1 = undefined as unknown as Role;
    const routine = db.routines("kael")[0]!;
    expect(await routines.run(routine, { kind: "hand" })).toBeNull();
    expect(db.notices("kael")[0]!.text).toMatch(/no longer in its book/);
  });
});

describe("learning", () => {
  it("looks back at chats once, records what it learned, and says so", async () => {
    const chat = await newChat();
    await say(chat.id, "remember Corner Market is groceries");
    // The look back's model records a memory (scripted through its message).
    const step = aiPort.step;
    aiPort.step = async (user, input, onText) => {
      const messages = input.messages as Message[];
      if (messages.length === 1)
        return {
          ok: true,
          cost: COST,
          message: {
            model: "fake",
            stop_reason: "tool_use",
            content: [
              {
                type: "tool_use",
                id: "r1",
                name: "write_remember",
                input: { scope: "book", book: "b1", text: "Corner Market is groceries." },
              },
              { type: "tool_use", id: "r2", name: "write_add_transaction", input: { book: "b1" } },
            ],
          },
        };
      return step(user, input, onText);
    };
    try {
      expect(await reflect.person("kael")).toEqual({ learned: 1 });
    } finally {
      aiPort.step = step;
    }
    expect(db.notices("kael")).toMatchObject([
      { kind: "learning", text: "Lu learned: Corner Market is groceries." },
    ]);
    // It changes nothing in books.
    expect(seen.some((s) => s.method === "POST" && s.url.includes("/transactions"))).toBe(false);
    // Not read again, and not listed among chats.
    expect(await reflect.person("kael")).toBeNull();
    expect(db.chats("kael").map((c) => c.id)).toEqual([chat.id]);
    // A notice's memory can be forgotten.
    const memory = db.notices("kael")[0]!.memory_id!;
    expect((await call(`/memories/${memory}`, "DELETE")).status).toBe(204);
  });
});
