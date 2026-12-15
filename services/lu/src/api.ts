/**
 * Lu's API, at /api/lu/v1, behind Traefik's session check: every request carries the person
 * `auth` vouched for (X-User-Id, and their name and email), and everything here is theirs, or
 * a book's they're in (the ledger says their role). Lu's own calls to the ledger, `app` and `ai`
 * act as them, through Lu (`X-Acting-Via: lu;chat=…`).
 *
 * Inside the stack only (not routed by the gateway): `/internal/events` (what happened in a
 * book, for routines) and `/internal/books/:book/memories` (a book's memories, for its AI's
 * categorizing).
 */
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { Hono, type Context } from "hono";

import { api as upstream, type Fetch } from "@luminous-money/tools";

import type { AiPort } from "./ai.js";
import type { Bus, Live } from "./bus.js";
import { turnContext } from "./context.js";
import {
  EVENTS,
  ITEM_KINDS,
  StaleVersion,
  type Chat,
  type EventName,
  type Item,
  type ItemIn,
  type LuDb,
  type Memory,
  type Skill,
} from "./db.js";
import { KINDS, typeOf, type Files } from "./files.js";
import { atLeast, LU_TOOLS, type Role } from "./lutools.js";
import { itemLine, type Page } from "./prompt.js";
import type { Reflect } from "./reflect.js";
import type { Routines } from "./routines.js";
import type { Person, Runner } from "./runner.js";
import { luVia } from "./via.js";

type Env = { Variables: { user: string; person: Person } };

export const NEW_CHAT = "New chat";

/** How often a quiet stream says it's still there (Emmer's nginx gives up at 60 seconds). */
const HEARTBEAT_MS = 15_000;

export function createApi({
  db,
  bus,
  files,
  ai,
  runner,
  routines,
  reflect,
  services,
  roleOf,
  fetcher,
}: {
  db: LuDb;
  bus: Bus;
  files: Files;
  ai: AiPort;
  runner: Runner;
  routines: Routines;
  reflect: Reflect;
  services: { ledgerUrl: string; appUrl: string; aiUrl: string };
  roleOf: (user: string, book: string) => Promise<Role | null>;
  fetcher?: Fetch;
}) {
  const root = new Hono<Env>();
  const api = new Hono<Env>().basePath("/api/lu/v1");
  // A message and its context are small; a file is at most 10 MB (a PDF).
  api.use(
    "*",
    bodyLimit({
      maxSize: 11 * 1024 * 1024,
      onError: (c) => c.json({ detail: "a request is at most 10 MB" }, 413),
    })
  );

  api.use("*", async (c, next) => {
    const user = c.req.header("x-user-id");
    if (!user) return c.json({ detail: "not logged in" }, 401);
    const headers: Record<string, string> = {};
    for (const name of ["x-user-name", "x-user-email", "x-user-email-verified"]) {
      const value = c.req.header(name);
      if (value) headers[name] = value;
    }
    if (Object.keys(headers).length) db.rememberPerson(user, headers);
    c.set("user", user);
    c.set("person", {
      id: user,
      headers: Object.keys(headers).length ? headers : db.personHeaders(user),
    });
    return next();
  });

  const nameOf = (person: Person) => {
    try {
      return person.headers["x-user-name"]
        ? decodeURIComponent(person.headers["x-user-name"])
        : null;
    } catch {
      return null;
    }
  };

  /** The services as the person, through Lu, for a chat. */
  const as = (person: Person, chat: string) => {
    const who = { id: person.id, headers: { ...person.headers, "x-acting-via": luVia(chat) } };
    return {
      ledger: upstream(`${services.ledgerUrl}/api/ledger/v1`, who, fetcher),
      app: upstream(`${services.appUrl}/api/app/v1`, who, fetcher),
    };
  };

  const stale = (c: Context, error: unknown) => {
    if (error instanceof StaleVersion) return c.json({ detail: error.message, code: "stale" }, 409);
    throw error;
  };

  const chatOf = (c: Context<Env>) => db.chat(c.get("user"), c.req.param("id")!);
  const notFound = (c: Context) => c.json({ detail: "not found" }, 404);

  // Whether Lu can be offered: up, on, and a key of the person's chosen for it. Without one, or
  // turned off, the PWA shows no way into Lu at all (Kael, 2026-12-01).
  api.get("/status", async (c) => {
    const settings = await ai.settings(c.get("user"));
    return c.json({
      ready: !!settings?.ready,
      reason: !settings
        ? "ai"
        : settings.ready
          ? null
          : settings.enabled === false
            ? "off"
            : "no-key",
      model: settings?.model ?? null,
    });
  });

  // Chats

  api.get("/chats", (c) =>
    c.json(
      db.chats(c.get("user"), {
        q: c.req.query("q") || undefined,
        archived: c.req.query("archived") === "true",
      })
    )
  );

  const checkItems = async (person: Person, items: unknown): Promise<ItemIn[] | string> => {
    if (!Array.isArray(items)) return "items are a list";
    const roles = new Map<string, Role | null>();
    for (const raw of items) {
      const item = raw as Partial<ItemIn>;
      if (
        !ITEM_KINDS.includes(item.kind as never) ||
        typeof item.book !== "string" ||
        typeof item.ref !== "string" ||
        typeof item.label !== "string"
      )
        return "an item is { kind, book, ref, label, data? }";
      if (!roles.has(item.book)) roles.set(item.book, await roleOf(person.id, item.book));
      if (!roles.get(item.book)) return "not found";
    }
    return items as ItemIn[];
  };

  /** Tell Lu (at its next turn) and the chat what changed in the working set. */
  const itemsChanged = (chat: string, who: string, added: Item[], removed: Item[]) => {
    if (!added.length && !removed.length) return;
    const lines = [
      ...(added.length ? [`${who} added to the working set:`, ...added.map(itemLine)] : []),
      ...(removed.length ? [`${who} removed from the working set:`, ...removed.map(itemLine)] : []),
    ];
    db.note(chat, lines.join("\n"));
    const event = db.append(chat, "items", { added, removed, by: "person" });
    bus.publish(chat, { type: "event", event });
  };

  /** A new chat, with what's selected as its working set. */
  api.post("/chats", async (c) => {
    const person = c.get("person");
    const body = (await c.req.json().catch(() => ({}))) as { title?: unknown; items?: unknown };
    const items = body.items === undefined ? [] : await checkItems(person, body.items);
    if (typeof items === "string")
      return c.json({ detail: items }, items === "not found" ? 404 : 422);
    const chat = db.createChat(
      person.id,
      typeof body.title === "string" && body.title.trim()
        ? body.title.trim().slice(0, 120)
        : NEW_CHAT
    );
    if (items.length) {
      const added = db.addItems(chat.id, items, "person");
      // The first turn tells Lu the whole working set; the chat shows what came with it.
      const event = db.append(chat.id, "items", { added, removed: [], by: "person" });
      bus.publish(chat.id, { type: "event", event });
    }
    return c.json(db.chat(person.id, chat.id), 201);
  });

  api.get("/chats/:id", (c) => {
    const chat = chatOf(c);
    if (!chat) return notFound(c);
    return c.json({
      chat,
      events: db.events(chat.id),
      items: db.items(chat.id),
      running: runner.isRunning(chat.id),
    });
  });

  /** Rename or archive a chat, against its `updated_at`. */
  api.patch("/chats/:id", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      title?: unknown;
      archived?: unknown;
      updated_at?: unknown;
    };
    if (typeof body.updated_at !== "string")
      return c.json({ detail: "send the updated_at you read" }, 422);
    if (!chatOf(c)) return notFound(c);
    try {
      return c.json(
        db.patchChat(c.get("user"), c.req.param("id"), {
          updated_at: body.updated_at,
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.archived === "boolean" ? { archived: body.archived } : {}),
        })
      );
    } catch (error) {
      return stale(c, error);
    }
  });

  api.delete("/chats/:id", (c) => {
    const chat = chatOf(c);
    if (!chat) return notFound(c);
    runner.stop(chat.id);
    const held = db.deleteChat(chat.user_id, chat.id);
    // A file goes with its chat, unless another chat holds it too.
    const elsewhere = new Set(
      db
        .chats(chat.user_id, { archived: false })
        .concat(db.chats(chat.user_id, { archived: true }))
        .flatMap((other) => db.filesOf(other.id).map((f) => f.id))
    );
    const gone = held.filter((id) => !elsewhere.has(id));
    db.deleteFiles(gone);
    files.remove(gone);
    return c.body(null, 204);
  });

  /** The person's message: a turn starts, and runs on its own (follow it on /events). */
  api.post("/chats/:id/messages", async (c) => {
    const person = c.get("person");
    const chat = chatOf(c);
    if (!chat) return notFound(c);
    if (runner.isRunning(chat.id))
      return c.json({ detail: "Lu is still answering: stop it, or wait", code: "running" }, 409);
    const body = (await c.req.json().catch(() => ({}))) as {
      text?: unknown;
      page?: unknown;
      files?: unknown;
    };
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const ids = Array.isArray(body.files) ? body.files.map(String) : [];
    if (!text && !ids.length) return c.json({ detail: "say something, or send a file" }, 422);
    const sent = ids.map((id) => db.file(person.id, id));
    if (sent.some((f) => !f)) return c.json({ detail: "a file isn't yours, or is gone" }, 422);
    const settings = await ai.settings(person.id);
    if (settings?.enabled === false)
      return c.json({ detail: "Lu is off: turn it on on the AI page", code: "off" }, 409);
    if (!settings?.ready)
      return c.json(
        { detail: "Lu needs one of your API keys: choose it on the AI page", code: "no-key" },
        409
      );

    const first = !db.transcript(chat.id).some((m) => m.role === "user");
    db.append(chat.id, "message", {
      role: "user",
      content: [
        ...sent.map((f) => ({
          type: "lu_file",
          file_id: f!.id,
          name: f!.name,
          media_type: f!.type,
        })),
        ...(text ? [{ type: "text", text: text.slice(0, 20_000) }] : []),
      ],
    });
    if (first && chat.title === NEW_CHAT)
      db.retitle(chat.id, (text || sent[0]!.name).split("\n")[0]!.slice(0, 60));
    const page = (body.page ?? null) as Page | null;
    const context = await turnContext({
      db,
      services: as(person, chat.id),
      chat,
      user: person.id,
      name: nameOf(person),
      page: page && typeof page === "object" && typeof page.title === "string" ? page : null,
      first,
    });
    if (context) db.append(chat.id, "message", { role: "system", content: context });
    for (const e of db.events(chat.id, chat.last_seq))
      bus.publish(chat.id, { type: "event", event: e });
    void runner.run(db.chat(person.id, chat.id)!, person);
    return c.json(db.chat(person.id, chat.id), 202);
  });

  api.post("/chats/:id/stop", (c) => {
    const chat = chatOf(c);
    if (!chat) return notFound(c);
    return c.json({ stopped: runner.stop(chat.id) });
  });

  /** The chat as it happens (server-sent events): every event after `after` (or
   * `Last-Event-ID`), then each as it's added, the model's text as it's written, and whether a
   * turn is running. A heartbeat every 15 seconds keeps a proxy from giving up. */
  api.get("/chats/:id/events", (c) => {
    const chat = chatOf(c);
    if (!chat) return notFound(c);
    const from = Number(c.req.header("last-event-id") ?? c.req.query("after") ?? 0) || 0;
    // A proxy in front (Emmer's nginx) mustn't hold the stream back.
    c.header("X-Accel-Buffering", "no");
    c.header("Cache-Control", "no-store");
    return streamSSE(c, async (stream) => {
      let sent = from;
      const queue: Live[] = [];
      let wake: (() => void) | null = null;
      const unsubscribe = bus.subscribe(chat.id, (live) => {
        queue.push(live);
        wake?.();
      });
      let open = true;
      stream.onAbort(() => {
        open = false;
        unsubscribe();
        wake?.();
      });
      const send = async (live: Live) => {
        if (live.type === "event") {
          if (live.event.seq <= sent) return;
          sent = live.event.seq;
          await stream.writeSSE({
            event: "event",
            id: String(live.event.seq),
            data: JSON.stringify(live.event),
          });
        } else await stream.writeSSE({ event: live.type, data: JSON.stringify(live) });
      };
      for (const event of db.events(chat.id, from)) await send({ type: "event", event });
      await send({ type: "state", state: runner.isRunning(chat.id) ? "running" : "idle" });
      while (open) {
        while (queue.length) await send(queue.shift()!);
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, HEARTBEAT_MS);
        });
        wake = null;
        if (open && !queue.length) await stream.writeSSE({ event: "ping", data: "" });
      }
    });
  });

  /** Add to the working set (from a selection, or the tray's + Add). */
  api.post("/chats/:id/items", async (c) => {
    const person = c.get("person");
    const chat = chatOf(c);
    if (!chat) return notFound(c);
    const body = (await c.req.json().catch(() => ({}))) as { items?: unknown };
    const items = await checkItems(person, body.items);
    if (typeof items === "string")
      return c.json({ detail: items }, items === "not found" ? 404 : 422);
    const added = db.addItems(chat.id, items, "person");
    itemsChanged(chat.id, nameOf(person) ?? "The person", added, []);
    return c.json(db.items(chat.id), 201);
  });

  api.delete("/chats/:id/items/:item", (c) => {
    const person = c.get("person");
    const chat = chatOf(c);
    if (!chat) return notFound(c);
    const removed = db.removeItems(chat.id, [Number(c.req.param("item"))]);
    if (!removed.length) return notFound(c);
    itemsChanged(chat.id, nameOf(person) ?? "The person", [], removed);
    return c.json(db.items(chat.id));
  });

  /** 👍 (1), 👎 (-1) or neither (null) on an answer: the nightly look back reads it. */
  api.post("/chats/:id/feedback", async (c) => {
    const chat = chatOf(c);
    if (!chat) return notFound(c);
    const body = (await c.req.json().catch(() => ({}))) as { seq?: unknown; value?: unknown };
    if (typeof body.seq !== "number" || ![1, -1, null].includes(body.value as number | null))
      return c.json({ detail: "send the answer's seq, and 1, -1 or null" }, 422);
    if (!db.feedback(chat.id, body.seq, body.value as number | null)) return notFound(c);
    return c.body(null, 204);
  });

  // Files sent to Lu

  api.post("/files", async (c) => {
    const form = await c.req.parseBody();
    const file = form["file"];
    if (!(file instanceof File)) return c.json({ detail: "send the file as `file`" }, 422);
    const type = typeOf(file.type, file.name);
    const kind = KINDS[type];
    if (!kind)
      return c.json(
        { detail: "Lu reads photos (JPEG, PNG, GIF, WebP), PDFs and CSV or text files" },
        415
      );
    if (file.size > kind.max)
      return c.json(
        {
          detail: `a ${kind.what === "text" ? "text file" : kind.what} is at most ${kind.max / 1024 / 1024} MB`,
        },
        413
      );
    const record = db.addFile(c.get("user"), file.name.slice(0, 200), type, file.size);
    files.write(record.id, new Uint8Array(await file.arrayBuffer()));
    return c.json(record, 201);
  });

  api.get("/files/:id", (c) => {
    const found = db.file(c.get("user"), c.req.param("id"));
    if (!found) return notFound(c);
    const safe = found.type.startsWith("image/") || found.type === "application/pdf";
    return new Response(new Uint8Array(files.read(found.id)), {
      headers: {
        "content-type": found.type,
        "content-disposition": `${safe ? "inline" : "attachment"}; filename="${found.name.replace(/["\\\r\n]/g, "_")}"`,
        "content-security-policy":
          "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        "x-content-type-options": "nosniff",
      },
    });
  });

  // Memories, skills, routines: the person's own and their books'

  /** The person's books with their roles. */
  const booksOf = async (person: Person) =>
    (await as(person, "settings")
      .ledger.get("/books")
      .catch(() => [])) as {
      id: string;
      name: string;
      role: Role | null;
    }[];

  const shown = <T extends { user_id: string; book_id: string | null }>(
    things: T[],
    user: string,
    books: { id: string; name: string; role: Role | null }[]
  ) => {
    const by = new Map(books.map((b) => [b.id, b]));
    return things.map((t) => ({
      ...t,
      book_name: t.book_id ? (by.get(t.book_id)?.name ?? t.book_id) : null,
      can_edit: t.book_id ? atLeast(by.get(t.book_id)?.role ?? null, "write") : t.user_id === user,
    }));
  };

  /** May the person change this (their own, or a book's they can write)? */
  const mayChange = async (
    person: Person,
    found: { user_id: string; book_id: string | null } | undefined
  ) => {
    if (!found) return false;
    if (!found.book_id) return found.user_id === person.id;
    return atLeast(await roleOf(person.id, found.book_id), "write");
  };

  api.get("/memories", async (c) => {
    const person = c.get("person");
    const books = await booksOf(person);
    return c.json(
      shown(
        db.memories(
          person.id,
          books.map((b) => b.id)
        ),
        person.id,
        books
      )
    );
  });

  api.post("/memories", async (c) => {
    const person = c.get("person");
    const body = (await c.req.json().catch(() => ({}))) as { text?: unknown; book?: unknown };
    if (typeof body.text !== "string" || !body.text.trim())
      return c.json({ detail: "say what to remember" }, 422);
    const book = typeof body.book === "string" ? body.book : null;
    if (book && !atLeast(await roleOf(person.id, book), "write"))
      return c.json({ detail: "only a writer of the book can do that" }, 403);
    return c.json(
      db.addMemory({
        user_id: person.id,
        book_id: book,
        text: body.text.slice(0, 1000),
        source: "person",
        chat_id: null,
      }),
      201
    );
  });

  api.patch("/memories/:id", async (c) => {
    const person = c.get("person");
    const found = db.memory(c.req.param("id"));
    if (!(await mayChange(person, found))) return notFound(c);
    const body = (await c.req.json().catch(() => ({}))) as { text?: unknown; updated_at?: unknown };
    if (typeof body.text !== "string" || typeof body.updated_at !== "string")
      return c.json({ detail: "send its text and the updated_at you read" }, 422);
    try {
      return c.json(db.editMemory(found!.id, body.text, body.updated_at));
    } catch (error) {
      return stale(c, error);
    }
  });

  api.delete("/memories/:id", async (c) => {
    const found = db.memory(c.req.param("id"));
    if (!(await mayChange(c.get("person"), found))) return notFound(c);
    db.deleteMemory(found!.id);
    return c.body(null, 204);
  });

  api.get("/skills", async (c) => {
    const person = c.get("person");
    const books = await booksOf(person);
    return c.json(
      shown(
        db.skills(
          person.id,
          books.map((b) => b.id)
        ),
        person.id,
        books
      )
    );
  });

  /** The Lu tools that change the person's own things, used as the API does them. */
  const toolCall = async (c: Context<Env>, name: string, args: Record<string, unknown>) => {
    const person = c.get("person");
    const tool = LU_TOOLS.find((t) => t.name === name)!;
    const services = as(person, "settings");
    try {
      return await tool.run(
        {
          ...services,
          db,
          user: person.id,
          chat: { id: "settings", operation: "chat" } as Chat,
          files,
          block: () => {},
          itemsChanged: () => {},
          roleIn: (book) => roleOf(person.id, book),
          runRoutine: (r, trigger) => routines.run(r, trigger as never),
          endTurn: () => {},
        },
        args
      );
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (typeof status === "number")
        return { refused: { status, detail: (error as Error).message } };
      throw error;
    }
  };

  const answer = (c: Context, result: unknown, status: 200 | 201 = 200) => {
    const refused = (result as { refused?: { status: number; detail: string } } | null)?.refused;
    if (refused) return c.json({ detail: refused.detail }, refused.status as 404);
    return result === null ? c.body(null, 204) : c.json(result, status);
  };

  api.post("/skills", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return answer(
      c,
      await toolCall(c, "write_add_skill", { ...body, scope: body.book ? "book" : "me" }),
      201
    );
  });
  api.patch("/skills/:id", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return answer(c, await toolCall(c, "write_edit_skill", { ...body, id: c.req.param("id") }));
  });
  api.delete("/skills/:id", async (c) =>
    answer(c, await toolCall(c, "delete_skill", { id: c.req.param("id") }))
  );

  api.get("/routines", (c) => c.json(db.routines(c.get("user"))));
  api.post("/routines", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return answer(c, await toolCall(c, "write_add_routine", body), 201);
  });
  api.patch("/routines/:id", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return answer(c, await toolCall(c, "write_edit_routine", { ...body, id: c.req.param("id") }));
  });
  api.delete("/routines/:id", async (c) =>
    answer(c, await toolCall(c, "delete_routine", { id: c.req.param("id") }))
  );
  api.post("/routines/:id/run", async (c) => {
    const routine = db.routine(c.req.param("id"));
    if (!routine || routine.user_id !== c.get("user")) return notFound(c);
    const run = await routines.run(routine, { kind: "hand" });
    return run ? c.json(run, 202) : c.json({ detail: "it couldn't start: see the notice" }, 409);
  });

  // Notices: a routine's run, something Lu learned

  api.get("/notices", (c) =>
    c.json(db.notices(c.get("user"), { all: c.req.query("all") === "true" }))
  );
  api.post("/notices/read", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { id?: unknown };
    db.readNotice(c.get("user"), typeof body.id === "string" ? body.id : null);
    return c.body(null, 204);
  });

  /** Forget the caller (`app` calls this when their account is deleted). */
  api.delete("/me", (c) => {
    for (const chat of db.chats(c.get("user"))) runner.stop(chat.id);
    const gone = db.forgetUser(c.get("user"));
    files.remove(gone);
    return c.body(null, 204);
  });

  /** Forget a book once the ledger no longer has it (`app` calls this when it's deleted). */
  api.delete("/books/:book", async (c) => {
    const role = await roleOf(c.get("user"), c.req.param("book"));
    if (role && role !== "owner") return c.json({ detail: "only the owner can do that" }, 403);
    db.forgetBook(c.req.param("book"));
    return c.body(null, 204);
  });

  /** Run the nightly look back now, for the caller (tests, and the curious). */
  api.post("/reflect", async (c) =>
    c.json((await reflect.person(c.get("user"))) ?? { learned: 0 })
  );

  root.route("/", api);

  // Inside the stack only

  /** What happened in a book (`app`): `{ book, kind, ids? }`, for routines that run after it. */
  root.post("/internal/events", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      book?: unknown;
      kind?: unknown;
      ids?: unknown;
      detail?: unknown;
    };
    if (typeof body.book !== "string" || !EVENTS.includes(body.kind as EventName))
      return c.json({ detail: `send the book and the kind (${EVENTS.join(", ")})` }, 422);
    const routinesRun = await routines.event({
      kind: body.kind as EventName,
      book: body.book,
      ...(Array.isArray(body.ids) ? { ids: body.ids.map(String) } : {}),
      ...(typeof body.detail === "string" ? { detail: body.detail } : {}),
    });
    return c.json({ routines: routinesRun });
  });

  /** A book's memories, for its AI's categorizing (`ai`): its old guidance becomes the first,
   * once. */
  root.post("/internal/books/:book/memories", async (c) => {
    const book = c.req.param("book");
    const body = (await c.req.json().catch(() => ({}))) as { guidance?: unknown; user?: unknown };
    if (typeof body.guidance === "string" && body.guidance.trim() && db.adoptGuidance(book))
      db.addMemory({
        user_id: typeof body.user === "string" ? body.user : "",
        book_id: book,
        text: body.guidance.trim(),
        source: "guidance",
        chat_id: null,
      });
    else db.adoptGuidance(book);
    return c.json({ memories: db.bookMemories(book).map((m: Memory) => m.text) });
  });

  return root;
}

export type { Skill };
