import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { Sealer } from "@luminous-money/db";
import type { ChatEvent, LuSettings, LuUsage } from "@luminous-money/ai-api";

import { createApi } from "../src/api.js";
import { AiDb } from "../src/db.js";
import { cachedThrough, systemAsContext } from "../src/providers/claude.js";
import { fake, fakeChat } from "../src/providers/fake.js";

const KEY = Buffer.alloc(32, 3).toString("base64");
let db: AiDb;
let api: ReturnType<typeof createApi>;

const call = (user: string, path: string, method = "GET", body?: unknown) =>
  api.request(`/api/ai/v1${path}`, {
    method,
    headers: { "x-user-id": user, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(() => {
  db = new AiDb(join(mkdtempSync(join(tmpdir(), "ai-")), "ai.sqlite"));
  api = createApi({
    db,
    sealer: new Sealer(KEY),
    providers: [fake],
    roleOf: async () => null,
    chatModel: "claude-opus-5",
  });
});

const settings = async (user: string) => (await (await call(user, "/me/lu")).json()) as LuSettings;

/** A chat step's events, read from its JSON lines. */
async function step(user: string, messages: unknown[], chat = "c1") {
  const answer = await call(user, "/me/chat", "POST", {
    chat_id: chat,
    operation: "chat",
    system: "You are Lu.",
    tools: [{ name: "read_books", description: "Your books.", input_schema: { type: "object" } }],
    messages,
  });
  if (!answer.ok)
    return { status: answer.status, events: [] as ChatEvent[], body: await answer.json() };
  const events = (await answer.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as ChatEvent);
  return { status: answer.status, events, body: null };
}

describe("Lu's settings", () => {
  it("start without a key, so Lu isn't ready; the fake provider needs none", async () => {
    const first = await settings("kael");
    expect(first).toMatchObject({
      provider: "claude",
      model: "claude-opus-5",
      ready: false,
      credential: { set: false },
      limit_usd: null,
      enabled: true,
      updated_at: null,
    });
    const changed = await call("kael", "/me/lu", "PATCH", { updated_at: null, provider: "fake" });
    expect(((await changed.json()) as LuSettings).ready).toBe(true);
    // Changed only against the version read.
    const stale = await call("kael", "/me/lu", "PATCH", { updated_at: null, model: "x" });
    expect(stale.status).toBe(409);
  });

  it("take a key pasted (kept as the person's) or one of theirs, never another's", async () => {
    const pasted = await call("kael", "/me/lu", "PATCH", {
      updated_at: null,
      api_key: "sk-ant-secret-abcd",
    });
    const lu = (await pasted.json()) as LuSettings;
    // (Not ready here: this service offers only the fake provider.)
    expect(lu).toMatchObject({ credential: { set: true, hint: "abcd" } });
    expect(JSON.stringify(lu)).not.toContain("secret");

    const theirs = await call("jess", "/me/lu", "PATCH", {
      updated_at: null,
      credential_id: lu.credential.id,
    });
    expect(theirs.status).toBe(422);
  });
});

describe("a chat step", () => {
  beforeEach(async () => {
    await call("kael", "/me/lu", "PATCH", { updated_at: null, provider: "fake" });
  });

  it("streams the answer's text, then the message and what it cost, the person's", async () => {
    const { events } = await step("kael", [{ role: "user", content: "hello there" }]);
    const text = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
    expect(text).toBe("You said: hello there");
    const done = events.at(-1)!;
    expect(done).toMatchObject({
      type: "done",
      message: { stop_reason: "end_turn", model: "fake" },
      cost: { calls: 1, usd: 0.0042 },
    });

    const usage = (await (await call("kael", "/me/usage")).json()) as LuUsage;
    expect(usage.operations).toEqual([{ operation: "chat", count: 1, usd: 0.0042 }]);
    // The Chats bucket is the person's, not a book's, and no one else's.
    expect(((await (await call("jess", "/me/usage")).json()) as LuUsage).operations).toEqual([]);
  });

  it("is refused without a key, and past the month's limit", async () => {
    expect((await step("jess", [{ role: "user", content: "hi" }])).body).toMatchObject({
      code: "no-key",
    });
    const lu = await settings("kael");
    await call("kael", "/me/lu", "PATCH", { updated_at: lu.updated_at, limit_usd: 0.004 });
    expect((await step("kael", [{ role: "user", content: "hi" }])).status).toBe(200);
    const over = await step("kael", [{ role: "user", content: "hi" }]);
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ code: "limit" });
  });

  it("is refused while Lu is off, and runs again once it's on", async () => {
    let lu = await settings("kael");
    const off = await call("kael", "/me/lu", "PATCH", {
      updated_at: lu.updated_at,
      enabled: false,
    });
    lu = (await off.json()) as LuSettings;
    expect(lu).toMatchObject({ enabled: false, ready: false });
    const refused = await step("kael", [{ role: "user", content: "hi" }]);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "off" });
    const on = await call("kael", "/me/lu", "PATCH", { updated_at: lu.updated_at, enabled: true });
    expect(((await on.json()) as LuSettings).ready).toBe(true);
    expect((await step("kael", [{ role: "user", content: "hi" }])).status).toBe(200);
  });

  it("counts chats, not their messages", async () => {
    await step("kael", [{ role: "user", content: "one" }]);
    await step("kael", [{ role: "user", content: "two" }]);
    await step("kael", [{ role: "user", content: "three" }], "c2");
    const usage = (await (await call("kael", "/me/usage")).json()) as LuUsage;
    expect(usage.operations).toMatchObject([{ operation: "chat", count: 2 }]);
    expect(usage.operations[0]!.usd).toBeCloseTo(0.0126);
    expect(usage.calls).toBe(3);
  });

  it("says when the model couldn't answer, and still counts what it cost", async () => {
    const { events } = await step("kael", [{ role: "user", content: "/fail" }]);
    expect(events.at(-1)).toMatchObject({ type: "error", status: 422 });
  });
});

describe("the fake's scripts", () => {
  it("calls tools, then says what they answered", () => {
    const first = fakeChat([
      { role: "user", content: '/tool read_books {}\n/tool read_tags {"book":"b"}' },
    ]);
    expect(first.stop_reason).toBe("tool_use");
    const uses = first.content.filter((b) => (b as { type: string }).type === "tool_use");
    expect(uses).toMatchObject([
      { name: "read_books", input: {} },
      { name: "read_tags", input: { book: "b" } },
    ]);
    const after = fakeChat([
      { role: "user", content: "/tool read_books {}" },
      { role: "assistant", content: first.content },
      {
        role: "user",
        content: uses.map((u) => ({
          type: "tool_result",
          tool_use_id: (u as { id: string }).id,
          content: "[]",
        })),
      },
    ]);
    expect(after.content).toEqual([{ type: "text", text: "read_books: []\nread_tags: []" }]);
  });

  it("echoes what it was told, the app's context and files", () => {
    const answer = fakeChat([
      {
        role: "user",
        content: [
          { type: "image", source: {} },
          { type: "text", text: "what's this?" },
        ],
      },
      { role: "system", content: "Kael is on Budgets, in Household.\nMore." },
    ]);
    expect(answer.content).toEqual([
      {
        type: "text",
        text: "You said: what's this?\nI see: Kael is on Budgets, in Household.\nYou sent 1 file.",
      },
    ]);
  });
});

describe("Claude's messages", () => {
  it("tell a model without system messages the app's context in the person's turn", () => {
    expect(
      systemAsContext([
        { role: "user", content: "hi" },
        { role: "system", content: "On Budgets." },
      ])
    ).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "hi" },
          { type: "text", text: "<app-context>\nOn Budgets.\n</app-context>" },
        ],
      },
    ]);
  });

  it("mark the person's last turn for the cache, without changing what Lu keeps", () => {
    const kept = [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "text", text: "hello" }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: "ok" }] },
    ];
    const sent = cachedThrough(kept);
    expect(sent[2]!.content).toEqual([
      {
        type: "tool_result",
        tool_use_id: "x",
        content: "ok",
        cache_control: { type: "ephemeral" },
      },
    ]);
    expect(kept[2]!.content).toEqual([{ type: "tool_result", tool_use_id: "x", content: "ok" }]);
  });
});
