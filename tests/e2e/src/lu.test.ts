/**
 * Lu, the in-app assistant, end to end through the gateway: the person's key (the fake
 * provider, which plays scripts), a chat whose tools act as them and are attributed to Lu, the
 * live stream, books they're not in or can only read, and a forged `X-Acting-Via` replaced.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import {
  BASE_URL,
  OPENING,
  beancount,
  eventually,
  newUser,
  stackIsUp,
  uniqueBook,
} from "./support.ts";

type User = Awaited<ReturnType<typeof newUser>>;

const call = (user: User, path: string, init: RequestInit & { json?: unknown } = {}) => {
  const { json, ...rest } = init;
  return fetch(`${BASE_URL}${path}`, {
    ...rest,
    headers: {
      authorization: `Bearer ${user.token}`,
      ...(json === undefined ? {} : { "content-type": "application/json" }),
      ...(rest.headers as Record<string, string>),
    },
    body: json === undefined ? rest.body : JSON.stringify(json),
  });
};

/** A user with a book, and Lu on the fake provider (no key needed). */
async function ready() {
  const user = await newUser();
  const book = uniqueBook("lu");
  const { response } = await user.ledger.POST("/api/ledger/v1/books/{book_id}/import", {
    params: { path: { book_id: book } },
    ...beancount(OPENING),
  });
  assert.equal(response.status, 200);
  const lu = await call(user, "/api/ai/v1/me/lu", {
    method: "PATCH",
    json: { updated_at: null, provider: "fake" },
  });
  assert.equal(lu.status, 200);
  return { user, book };
}

/** Send a message, and wait for its turn to end: the chat's events. */
async function say(user: User, chat: string, text: string) {
  const sent = await call(user, `/api/lu/v1/chats/${chat}/messages`, {
    method: "POST",
    json: { text },
  });
  assert.equal(sent.status, 202, await sent.clone().text());
  return eventually(async () => {
    const view = (await (await call(user, `/api/lu/v1/chats/${chat}`)).json()) as {
      running: boolean;
      events: { kind: string; payload: Record<string, unknown> }[];
    };
    assert.equal(view.running, false);
    assert.ok(view.events.some((e) => e.kind === "turn" && e.payload.state === "ended"));
    return view.events;
  });
}

describe("Lu", () => {
  before(stackIsUp);

  it("isn't ready without a key of the person's; with one, it is", async () => {
    const user = await newUser();
    const before = (await (await call(user, "/api/lu/v1/status")).json()) as { ready: boolean };
    assert.equal(before.ready, false);
    await call(user, "/api/ai/v1/me/lu", {
      method: "PATCH",
      json: { updated_at: null, provider: "fake" },
    });
    const after = (await (await call(user, "/api/lu/v1/status")).json()) as { ready: boolean };
    assert.equal(after.ready, true);
  });

  it("works with the book as the person, and what it adds says it's Lu's", async () => {
    const { user, book } = await ready();
    const chat = (await (
      await call(user, "/api/lu/v1/chats", { method: "POST", json: {} })
    ).json()) as { id: string };
    const transaction = {
      date: "2024-03-01",
      payee: "Corner Market",
      postings: [
        { account: "Expenses:Food", units: { number: "38.10", currency: "USD" } },
        { account: "Assets:Bank:Checking" },
      ],
    };
    const events = await say(
      user,
      chat.id,
      `/tool write_add_transaction ${JSON.stringify({ book, transaction })}`
    );
    const action = events.find((e) => e.kind === "action");
    assert.ok(action, "a line saying what it did");
    const ref = action.payload.ref as { kind: string; ref: string };
    assert.equal(ref.kind, "transaction");

    const history = (await (
      await call(user, `/api/app/v1/books/${book}/transactions/${ref.ref}/history`)
    ).json()) as { op: string; via: string; user_id: string }[];
    assert.equal(history.length, 1);
    assert.equal(history[0]!.op, "added");
    assert.equal(history[0]!.user_id, user.id);
    assert.equal(history[0]!.via, `lu;chat=${chat.id}`);

    // The usage is the person's: the Chats bucket, counted in chats (this one's two steps, the
    // tool's call and the answer after it, are one chat).
    const usage = (await (await call(user, "/api/ai/v1/me/usage")).json()) as {
      calls: number;
      operations: { operation: string; count: number }[];
    };
    assert.ok(usage.operations.some((o) => o.operation === "chat" && o.count === 1));
    assert.ok(usage.calls >= 2);
  });

  it("can't reach a book the person isn't in, nor change one they can only read", async () => {
    const { user } = await ready();
    const { book: theirs, user: owner } = await ready();
    const chat = (await (
      await call(user, "/api/lu/v1/chats", { method: "POST", json: {} })
    ).json()) as { id: string };
    let events = await say(
      user,
      chat.id,
      `/tool read_accounts ${JSON.stringify({ book: theirs })}`
    );
    const answers = (e: { kind: string; payload: Record<string, unknown> }[]) =>
      e
        .filter((x) => x.kind === "message" && x.payload.role === "user")
        .flatMap((x) =>
          Array.isArray(x.payload.content)
            ? (x.payload.content as { type: string; content?: string; is_error?: boolean }[])
            : []
        );
    const refused = answers(events).find((b) => b.type === "tool_result");
    assert.ok(refused?.is_error);
    assert.match(String(refused?.content), /404/);

    // Shared to read only: reading works, changing doesn't.
    const invite = await call(owner, `/api/app/v1/books/${theirs}/invites`, {
      method: "POST",
      json: { role: "read", email: user.email },
    });
    assert.ok(invite.ok, await invite.clone().text());
    const { token } = (await invite.json()) as { token: string };
    const accepted = await call(user, `/api/app/v1/invites/${encodeURIComponent(token)}/accept`, {
      method: "POST",
    });
    assert.ok(accepted.ok, await accepted.clone().text());
    events = await say(
      user,
      chat.id,
      `/tool write_add_transaction ${JSON.stringify({ book: theirs, transaction: { date: "2024-03-01", postings: [] } })}`
    );
    const forbidden = answers(events)
      .filter((b) => b.type === "tool_result")
      .at(-1);
    assert.ok(forbidden?.is_error);
    assert.match(String(forbidden?.content), /403/);
  });

  it("streams a chat's events, from where it left off", async () => {
    const { user } = await ready();
    const chat = (await (
      await call(user, "/api/lu/v1/chats", { method: "POST", json: {} })
    ).json()) as { id: string };
    await say(user, chat.id, "hello");
    const controller = new AbortController();
    const response = await call(user, `/api/lu/v1/chats/${chat.id}/events?after=1`, {
      signal: controller.signal,
    });
    assert.equal(response.headers.get("content-type")?.split(";")[0], "text/event-stream");
    const reader = response.body!.getReader();
    let text = "";
    while (!/event: state/.test(text))
      text += new TextDecoder().decode((await reader.read()).value);
    controller.abort();
    assert.match(text, /You said: hello/);
    assert.doesNotMatch(text, /^id: 1$/m);
  });

  it("is told what a forged X-Acting-Via says: nothing, the gateway replaces it", async () => {
    const { user, book } = await ready();
    const { data } = await user.ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
      params: { path: { book_id: book } },
      body: {
        date: "2024-03-02",
        flag: "*",
        narration: "",
        postings: [
          { account: "Expenses:Food", units: { number: "1.00", currency: "USD" } },
          { account: "Assets:Bank:Checking" },
        ],
      },
      headers: { "X-Acting-Via": "lu;chat=forged" },
    });
    const history = (await (
      await call(user, `/api/app/v1/books/${book}/transactions/${data!.id}/history`)
    ).json()) as { via: string }[];
    assert.equal(history[0]!.via, "app");
  });

  it("keeps chats private, and refuses a file it can't read", async () => {
    const { user } = await ready();
    const other = await newUser();
    const chat = (await (
      await call(user, "/api/lu/v1/chats", { method: "POST", json: {} })
    ).json()) as { id: string };
    assert.equal((await call(other, `/api/lu/v1/chats/${chat.id}`)).status, 404);
    const form = new FormData();
    form.set(
      "file",
      new File([new Uint8Array([1])], "a.exe", { type: "application/x-msdownload" })
    );
    assert.equal(
      (await call(user, "/api/lu/v1/files", { method: "POST", body: form })).status,
      415
    );
  });
});
