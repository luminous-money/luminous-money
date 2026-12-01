/**
 * Lu's database (`lu.sqlite`): people's chats (each an append-only list of events: the model's
 * transcript, and what the panel shows beside it), each chat's working set, files sent to Lu,
 * memories, skills, routines, and notices (a routine's run, something Lu learned).
 *
 * Chats are their person's alone. Memories, skills and routines are a person's, or a book's (its
 * members read them, its writers change them): who may is the caller's role in the book, which
 * the API asks the ledger.
 */
import { randomUUID } from "node:crypto";

import {
  after,
  createTable,
  migrate,
  now,
  open,
  transaction,
  type DatabaseSync,
  type Migration,
} from "@luminous-money/db";

export const MIGRATIONS: Migration[] = [
  // 1: Lu (2026-12-01).
  [
    createTable("chat", [
      "id TEXT PRIMARY KEY",
      "user_id TEXT NOT NULL",
      "title TEXT NOT NULL",
      "routine_id TEXT", // a routine's run
      "operation TEXT NOT NULL DEFAULT 'chat'", // chat, routine, reflect
      "archived INTEGER NOT NULL DEFAULT 0",
      "state TEXT NOT NULL DEFAULT 'idle'", // idle, running
      "books TEXT NOT NULL DEFAULT '[]'", // JSON: the books it reached
      "loaded TEXT NOT NULL DEFAULT '[\"base\"]'", // JSON: the skills loaded in it
      "page TEXT", // JSON: the page Lu was last told of
      "notes TEXT NOT NULL DEFAULT '[]'", // JSON: what to tell Lu at the next turn's start
      "cost_usd REAL NOT NULL DEFAULT 0",
      "cost_unknown INTEGER NOT NULL DEFAULT 0", // a call whose price isn't known
      "last_seq INTEGER NOT NULL DEFAULT 0",
      "last_at TEXT NOT NULL", // its latest event: chats are listed by it
      "reflected_at TEXT", // when the nightly look back read it
    ]),
    "CREATE INDEX chat_user ON chat (user_id, last_at)",
    createTable(
      "chat_event",
      [
        "chat_id TEXT NOT NULL REFERENCES chat (id) ON DELETE CASCADE",
        "seq INTEGER NOT NULL",
        "kind TEXT NOT NULL", // message, turn, action, block, items, error
        "payload TEXT NOT NULL", // JSON
        "feedback INTEGER", // 1 or -1 on an answer, the person's
      ],
      ["PRIMARY KEY (chat_id, seq)"]
    ),
    createTable("chat_item", [
      "id INTEGER PRIMARY KEY AUTOINCREMENT",
      "chat_id TEXT NOT NULL REFERENCES chat (id) ON DELETE CASCADE",
      "kind TEXT NOT NULL",
      "book_id TEXT NOT NULL",
      "ref TEXT NOT NULL", // its ID, or name (an account's, a fund's)
      "label TEXT NOT NULL",
      "data TEXT", // JSON: a filter's or a report's parameters
      "added_by TEXT NOT NULL", // person, lu
      "removed INTEGER NOT NULL DEFAULT 0",
    ]),
    "CREATE INDEX chat_item_chat ON chat_item (chat_id, id)",
    createTable("lu_file", [
      "id TEXT PRIMARY KEY",
      "user_id TEXT NOT NULL",
      "name TEXT NOT NULL",
      "type TEXT NOT NULL",
      "size INTEGER NOT NULL",
    ]),
    createTable("memory", [
      "id TEXT PRIMARY KEY",
      "user_id TEXT NOT NULL", // who saved it (for a book's, Lu acting for them, say)
      "book_id TEXT", // a book's; null: the person's own
      "text TEXT NOT NULL",
      "source TEXT NOT NULL", // person, lu, reflect, guidance
      "chat_id TEXT", // the chat it came from
    ]),
    "CREATE INDEX memory_user ON memory (user_id, book_id)",
    "CREATE INDEX memory_book ON memory (book_id)",
    createTable("skill", [
      "id TEXT PRIMARY KEY",
      "user_id TEXT NOT NULL",
      "book_id TEXT",
      "name TEXT NOT NULL",
      "description TEXT NOT NULL",
      "body TEXT NOT NULL",
    ]),
    "CREATE INDEX skill_user ON skill (user_id)",
    "CREATE INDEX skill_book ON skill (book_id)",
    createTable("routine", [
      "id TEXT PRIMARY KEY",
      "user_id TEXT NOT NULL",
      "book_id TEXT", // the book it's for, if one
      "name TEXT NOT NULL",
      "prompt TEXT NOT NULL",
      "schedule TEXT", // JSON: { every, at, weekday?, day? }
      "events TEXT NOT NULL DEFAULT '[]'", // JSON: the events it runs after
      "max_usd REAL NOT NULL DEFAULT 0.5",
      "paused INTEGER NOT NULL DEFAULT 0",
      "failures INTEGER NOT NULL DEFAULT 0",
      "last_run_at TEXT",
      "next_run_at TEXT", // its schedule's next time (UTC)
      "pending TEXT", // JSON: events gathered for its next run
      "fired TEXT NOT NULL DEFAULT '[]'", // JSON: budgets it ran for, by period (the budget event)
    ]),
    "CREATE INDEX routine_user ON routine (user_id)",
    createTable("notice", [
      "id TEXT PRIMARY KEY",
      "user_id TEXT NOT NULL",
      "kind TEXT NOT NULL", // routine, learning
      "text TEXT NOT NULL",
      "chat_id TEXT",
      "memory_id TEXT",
      "book_id TEXT",
      "read INTEGER NOT NULL DEFAULT 0",
    ]),
    "CREATE INDEX notice_user ON notice (user_id, read)",
    // A book whose AI guidance became its first memory (once).
    createTable("guidance_adopted", ["book_id TEXT PRIMARY KEY"]),
    // Who a person is (as auth said, on their latest request): routines and the nightly look
    // back act for them with no request of theirs.
    createTable("person", ["user_id TEXT PRIMARY KEY", "headers TEXT NOT NULL"]),
    // Lu's own bookkeeping: when the nightly look back last ran.
    createTable("lu_state", ["key TEXT PRIMARY KEY", "value TEXT NOT NULL"]),
  ],
];

export type Operation = "chat" | "routine" | "reflect";

export type Chat = {
  id: string;
  user_id: string;
  title: string;
  routine_id: string | null;
  operation: Operation;
  archived: boolean;
  state: "idle" | "running";
  books: string[];
  cost_usd: number;
  cost_unknown: boolean;
  last_seq: number;
  last_at: string;
  reflected_at: string | null;
  created_at: string;
  updated_at: string;
};

type ChatRecord = Omit<Chat, "archived" | "books" | "cost_unknown"> & {
  archived: number;
  books: string;
  cost_unknown: number;
  loaded: string;
  page: string | null;
  notes: string;
};

const toChat = (r: ChatRecord): Chat => ({
  id: r.id,
  user_id: r.user_id,
  title: r.title,
  routine_id: r.routine_id,
  operation: r.operation,
  archived: r.archived === 1,
  state: r.state,
  books: JSON.parse(r.books) as string[],
  cost_usd: r.cost_usd,
  cost_unknown: r.cost_unknown === 1,
  last_seq: r.last_seq,
  last_at: r.last_at,
  reflected_at: r.reflected_at,
  created_at: r.created_at,
  updated_at: r.updated_at,
});

export type EventKind = "message" | "turn" | "action" | "block" | "items" | "error";
export type ChatEvent = {
  seq: number;
  kind: EventKind;
  payload: unknown;
  feedback: number | null;
  at: string;
};

export const ITEM_KINDS = [
  "transaction",
  "account",
  "budget",
  "fund",
  "rule",
  "schedule",
  "loan",
  "tag",
  "report",
  "filter",
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** Something in a chat's working set: a reference, read fresh when it's used. */
export type Item = {
  id: number;
  kind: ItemKind;
  book: string;
  ref: string;
  label: string;
  data: unknown;
  added_by: "person" | "lu";
  removed: boolean;
};

export type ItemIn = Pick<Item, "kind" | "book" | "ref" | "label"> & { data?: unknown };

export type FileRecord = { id: string; user_id: string; name: string; type: string; size: number };

export type Memory = {
  id: string;
  user_id: string;
  book_id: string | null;
  text: string;
  source: "person" | "lu" | "reflect" | "guidance";
  chat_id: string | null;
  created_at: string;
  updated_at: string;
};

export type Skill = {
  id: string;
  user_id: string;
  book_id: string | null;
  name: string;
  description: string;
  body: string;
  created_at: string;
  updated_at: string;
};

export type Schedule = {
  every: "day" | "week" | "month";
  /** HH:MM, local to the routine's time zone. */
  at: string;
  /** 0 Sunday … 6 Saturday, for weekly ones. */
  weekday?: number;
  /** 1 … 28, for monthly ones. */
  day?: number;
  /** An IANA time zone (the book's, or the person's when they made it). */
  zone?: string;
};

export const EVENTS = ["sync", "receipt", "review", "budget", "month"] as const;
export type EventName = (typeof EVENTS)[number];

export type Routine = {
  id: string;
  user_id: string;
  book_id: string | null;
  name: string;
  prompt: string;
  schedule: Schedule | null;
  events: EventName[];
  max_usd: number;
  paused: boolean;
  failures: number;
  last_run_at: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
};

type RoutineRecord = Omit<Routine, "schedule" | "events" | "paused"> & {
  schedule: string | null;
  events: string;
  paused: number;
  pending: string | null;
  fired: string;
};

const toRoutine = (r: RoutineRecord): Routine => ({
  id: r.id,
  user_id: r.user_id,
  book_id: r.book_id,
  name: r.name,
  prompt: r.prompt,
  schedule: r.schedule ? (JSON.parse(r.schedule) as Schedule) : null,
  events: JSON.parse(r.events) as EventName[],
  max_usd: r.max_usd,
  paused: r.paused === 1,
  failures: r.failures,
  last_run_at: r.last_run_at,
  next_run_at: r.next_run_at,
  created_at: r.created_at,
  updated_at: r.updated_at,
});

export type Notice = {
  id: string;
  kind: "routine" | "learning";
  text: string;
  chat_id: string | null;
  memory_id: string | null;
  book_id: string | null;
  read: boolean;
  created_at: string;
};

/** An edit made against a version that has moved on. */
export class StaleVersion extends Error {}

const newId = () => randomUUID().replace(/-/g, "");

export class LuDb {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = open(path);
    migrate(this.db, MIGRATIONS);
  }

  // Chats

  createChat(
    user: string,
    title: string,
    { routine = null, operation = "chat" }: { routine?: string | null; operation?: Operation } = {}
  ): Chat {
    const id = newId();
    const stamp = now();
    this.db
      .prepare(
        `INSERT INTO chat (id, user_id, title, routine_id, operation, last_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, user, title, routine, operation, stamp, stamp, stamp);
    return this.chat(user, id)!;
  }

  private record(id: string): ChatRecord | undefined {
    return this.db.prepare("SELECT * FROM chat WHERE id = ?").get(id) as ChatRecord | undefined;
  }

  /** A chat, if it's `user`'s. */
  chat(user: string, id: string): Chat | undefined {
    const r = this.record(id);
    return r && r.user_id === user ? toChat(r) : undefined;
  }

  /** A person's chats, latest first: not the nightly look back's, archived only if asked. */
  chats(user: string, { q, archived = false }: { q?: string; archived?: boolean } = {}): Chat[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM chat WHERE user_id = ? AND operation != 'reflect' AND archived = ?
           AND (? IS NULL OR title LIKE ? ESCAPE '\\')
         ORDER BY last_at DESC LIMIT 200`
      )
      .all(
        user,
        archived ? 1 : 0,
        q ?? null,
        q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null
      ) as ChatRecord[];
    return rows.map(toChat);
  }

  /** Rename or archive a chat, against the version read. */
  patchChat(
    user: string,
    id: string,
    patch: { title?: string; archived?: boolean; updated_at: string }
  ): Chat {
    return transaction(this.db, () => {
      const current = this.chat(user, id);
      if (!current) throw new StaleVersion("no such chat");
      if (current.updated_at !== patch.updated_at)
        throw new StaleVersion("the chat changed since it was read");
      this.db
        .prepare(
          "UPDATE chat SET title = ?, archived = ?, updated_at = ? WHERE id = ? AND user_id = ?"
        )
        .run(
          patch.title?.trim() || current.title,
          (patch.archived ?? current.archived) ? 1 : 0,
          after(current.updated_at),
          id,
          user
        );
      return this.chat(user, id)!;
    });
  }

  /** Name a chat (Lu's `write_title`, or its first message): no version, it's Lu's own. */
  retitle(id: string, title: string): void {
    this.db
      .prepare("UPDATE chat SET title = ?, updated_at = ? WHERE id = ?")
      .run(title.trim().slice(0, 120), now(), id);
  }

  deleteChat(user: string, id: string): string[] {
    return transaction(this.db, () => {
      const files = this.filesOf(id).map((f) => f.id);
      this.db.prepare("DELETE FROM chat WHERE id = ? AND user_id = ?").run(id, user);
      return files;
    });
  }

  /** A chat's events after `after` (its sequence number), in order. */
  events(chat: string, after = 0): ChatEvent[] {
    return (
      this.db
        .prepare(
          "SELECT seq, kind, payload, feedback, created_at FROM chat_event WHERE chat_id = ? AND seq > ? ORDER BY seq"
        )
        .all(chat, after) as {
        seq: number;
        kind: EventKind;
        payload: string;
        feedback: number | null;
        created_at: string;
      }[]
    ).map((e) => ({
      seq: e.seq,
      kind: e.kind,
      payload: JSON.parse(e.payload),
      feedback: e.feedback,
      at: e.created_at,
    }));
  }

  /** The model's transcript: every message, in order. */
  transcript(chat: string): { role: string; content: unknown }[] {
    return (
      this.db
        .prepare(
          "SELECT payload FROM chat_event WHERE chat_id = ? AND kind = 'message' ORDER BY seq"
        )
        .all(chat) as { payload: string }[]
    ).map((r) => JSON.parse(r.payload) as { role: string; content: unknown });
  }

  /** Add an event to the end of a chat. */
  append(chat: string, kind: EventKind, payload: unknown): ChatEvent {
    return transaction(this.db, () => {
      const r = this.record(chat);
      if (!r) throw new Error(`no chat ${chat}`);
      const seq = r.last_seq + 1;
      const stamp = now();
      this.db
        .prepare(
          "INSERT INTO chat_event (chat_id, seq, kind, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
        )
        .run(chat, seq, kind, JSON.stringify(payload), stamp, stamp);
      this.db
        .prepare("UPDATE chat SET last_seq = ?, last_at = ? WHERE id = ?")
        .run(seq, stamp, chat);
      return { seq, kind, payload, feedback: null, at: stamp };
    });
  }

  setState(chat: string, state: "idle" | "running"): void {
    this.db.prepare("UPDATE chat SET state = ? WHERE id = ?").run(state, chat);
  }

  /** Chats left running by a restart: idle, each saying so. */
  settleInterrupted(): string[] {
    const ids = (
      this.db.prepare("SELECT id FROM chat WHERE state = 'running'").all() as { id: string }[]
    ).map((r) => r.id);
    for (const id of ids) {
      this.append(id, "error", { detail: "Lu was restarted in the middle of this answer." });
      this.append(id, "turn", { state: "ended", stop_reason: "interrupted" });
      this.setState(id, "idle");
    }
    return ids;
  }

  /** Add what a step cost. */
  addCost(chat: string, usd: number | null): void {
    this.db
      .prepare(
        "UPDATE chat SET cost_usd = cost_usd + ?, cost_unknown = cost_unknown OR ? WHERE id = ?"
      )
      .run(usd ?? 0, usd === null ? 1 : 0, chat);
  }

  /** Remember that the chat reached a book. */
  reached(chat: string, book: string): void {
    const r = this.record(chat);
    if (!r) return;
    const books = JSON.parse(r.books) as string[];
    if (books.includes(book)) return;
    this.db
      .prepare("UPDATE chat SET books = ? WHERE id = ?")
      .run(JSON.stringify([...books, book]), chat);
  }

  loaded(chat: string): Set<string> {
    return new Set(JSON.parse(this.record(chat)?.loaded ?? '["base"]') as string[]);
  }

  setLoaded(chat: string, loaded: Set<string>): void {
    this.db
      .prepare("UPDATE chat SET loaded = ? WHERE id = ?")
      .run(JSON.stringify([...loaded]), chat);
  }

  /** The page Lu was last told of (JSON), and a new one. */
  page(chat: string): string | null {
    return this.record(chat)?.page ?? null;
  }

  setPage(chat: string, page: string | null): void {
    this.db.prepare("UPDATE chat SET page = ? WHERE id = ?").run(page, chat);
  }

  /** Something to tell Lu when its next turn starts (a working set's change, say). */
  note(chat: string, text: string): void {
    const r = this.record(chat);
    if (!r) return;
    const notes = JSON.parse(r.notes) as string[];
    this.db
      .prepare("UPDATE chat SET notes = ? WHERE id = ?")
      .run(JSON.stringify([...notes, text]), chat);
  }

  /** What to tell Lu now, cleared. */
  takeNotes(chat: string): string[] {
    return transaction(this.db, () => {
      const notes = JSON.parse(this.record(chat)?.notes ?? "[]") as string[];
      this.db.prepare("UPDATE chat SET notes = '[]' WHERE id = ?").run(chat);
      return notes;
    });
  }

  /** The person's 👍 (1), 👎 (-1) or neither (null) on an answer. */
  feedback(chat: string, seq: number, value: number | null): boolean {
    return (
      this.db
        .prepare(
          "UPDATE chat_event SET feedback = ?, updated_at = ? WHERE chat_id = ? AND seq = ? AND kind = 'message'"
        )
        .run(value, now(), chat, seq).changes > 0
    );
  }

  // The working set

  items(chat: string, { removed = false } = {}): Item[] {
    return (
      this.db
        .prepare(`SELECT * FROM chat_item WHERE chat_id = ? AND (? OR removed = 0) ORDER BY id`)
        .all(chat, removed ? 1 : 0) as (Omit<Item, "data" | "removed" | "book"> & {
        data: string | null;
        removed: number;
        book_id: string;
      })[]
    ).map((r) => ({
      id: r.id,
      kind: r.kind,
      book: r.book_id,
      ref: r.ref,
      label: r.label,
      data: r.data ? JSON.parse(r.data) : null,
      added_by: r.added_by,
      removed: r.removed === 1,
    }));
  }

  /** Add to a chat's working set (what's there already stays once). */
  addItems(chat: string, items: ItemIn[], by: "person" | "lu"): Item[] {
    return transaction(this.db, () => {
      const present = new Set(this.items(chat).map((i) => `${i.kind}|${i.book}|${i.ref}`));
      const stamp = now();
      const added: number[] = [];
      for (const item of items) {
        const key = `${item.kind}|${item.book}|${item.ref}`;
        if (present.has(key)) continue;
        present.add(key);
        const result = this.db
          .prepare(
            `INSERT INTO chat_item (chat_id, kind, book_id, ref, label, data, added_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            chat,
            item.kind,
            item.book,
            item.ref,
            item.label.slice(0, 200),
            item.data === undefined || item.data === null ? null : JSON.stringify(item.data),
            by,
            stamp,
            stamp
          );
        added.push(Number(result.lastInsertRowid));
      }
      return this.items(chat).filter((i) => added.includes(i.id));
    });
  }

  removeItems(chat: string, ids: number[]): Item[] {
    return transaction(this.db, () => {
      const gone = this.items(chat).filter((i) => ids.includes(i.id));
      for (const item of gone)
        this.db
          .prepare("UPDATE chat_item SET removed = 1, updated_at = ? WHERE id = ? AND chat_id = ?")
          .run(now(), item.id, chat);
      return gone;
    });
  }

  // Files

  addFile(user: string, name: string, type: string, size: number): FileRecord {
    const id = newId();
    const stamp = now();
    this.db
      .prepare(
        "INSERT INTO lu_file (id, user_id, name, type, size, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .run(id, user, name, type, size, stamp, stamp);
    return { id, user_id: user, name, type, size };
  }

  file(user: string, id: string): FileRecord | undefined {
    return this.db
      .prepare("SELECT id, user_id, name, type, size FROM lu_file WHERE id = ? AND user_id = ?")
      .get(id, user) as FileRecord | undefined;
  }

  /** The files a chat's messages hold. */
  filesOf(chat: string): FileRecord[] {
    const ids = new Set<string>();
    for (const m of this.transcript(chat))
      if (Array.isArray(m.content))
        for (const b of m.content as { type: string; file_id?: string }[])
          if (b.type === "lu_file" && b.file_id) ids.add(b.file_id);
    const r = this.record(chat);
    return [...ids].flatMap((id) => (r ? (this.file(r.user_id, id) ?? []) : []));
  }

  deleteFiles(ids: string[]): void {
    for (const id of ids) this.db.prepare("DELETE FROM lu_file WHERE id = ?").run(id);
  }

  // Memories: a person's (book null), or a book's

  memories(user: string, books: string[]): Memory[] {
    return this.db
      .prepare(
        `SELECT * FROM memory WHERE (book_id IS NULL AND user_id = ?)
           OR book_id IN (SELECT value FROM json_each(?))
         ORDER BY created_at`
      )
      .all(user, JSON.stringify(books)) as Memory[];
  }

  /** The memories a chat saved (the look back's: what it learned). */
  memoriesFrom(chat: string): Memory[] {
    return this.db
      .prepare("SELECT * FROM memory WHERE chat_id = ? ORDER BY created_at")
      .all(chat) as Memory[];
  }

  bookMemories(book: string): Memory[] {
    return this.db
      .prepare("SELECT * FROM memory WHERE book_id = ? ORDER BY created_at")
      .all(book) as Memory[];
  }

  memory(id: string): Memory | undefined {
    return this.db.prepare("SELECT * FROM memory WHERE id = ?").get(id) as Memory | undefined;
  }

  addMemory(m: Pick<Memory, "user_id" | "book_id" | "text" | "source" | "chat_id">): Memory {
    const id = newId();
    const stamp = now();
    this.db
      .prepare(
        `INSERT INTO memory (id, user_id, book_id, text, source, chat_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, m.user_id, m.book_id, m.text.trim(), m.source, m.chat_id, stamp, stamp);
    return this.memory(id)!;
  }

  editMemory(id: string, text: string, updated_at: string): Memory {
    return transaction(this.db, () => {
      const current = this.memory(id);
      if (!current || current.updated_at !== updated_at)
        throw new StaleVersion("the memory changed since it was read");
      this.db
        .prepare("UPDATE memory SET text = ?, updated_at = ? WHERE id = ?")
        .run(text.trim(), after(current.updated_at), id);
      return this.memory(id)!;
    });
  }

  deleteMemory(id: string): void {
    this.db.prepare("DELETE FROM memory WHERE id = ?").run(id);
  }

  /** Whether the book's AI guidance became a memory yet; marks it so. */
  adoptGuidance(book: string): boolean {
    const stamp = now();
    return (
      this.db
        .prepare(
          "INSERT INTO guidance_adopted (book_id, created_at, updated_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING"
        )
        .run(book, stamp, stamp).changes > 0
    );
  }

  // Skills

  skills(user: string, books: string[]): Skill[] {
    return this.db
      .prepare(
        `SELECT * FROM skill WHERE (book_id IS NULL AND user_id = ?)
           OR book_id IN (SELECT value FROM json_each(?))
         ORDER BY name`
      )
      .all(user, JSON.stringify(books)) as Skill[];
  }

  skill(id: string): Skill | undefined {
    return this.db.prepare("SELECT * FROM skill WHERE id = ?").get(id) as Skill | undefined;
  }

  addSkill(s: Pick<Skill, "user_id" | "book_id" | "name" | "description" | "body">): Skill {
    const id = newId();
    const stamp = now();
    this.db
      .prepare(
        `INSERT INTO skill (id, user_id, book_id, name, description, body, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, s.user_id, s.book_id, s.name, s.description, s.body, stamp, stamp);
    return this.skill(id)!;
  }

  editSkill(
    id: string,
    patch: Partial<Pick<Skill, "name" | "description" | "body">> & { updated_at: string }
  ): Skill {
    return transaction(this.db, () => {
      const current = this.skill(id);
      if (!current || current.updated_at !== patch.updated_at)
        throw new StaleVersion("the skill changed since it was read");
      this.db
        .prepare(
          "UPDATE skill SET name = ?, description = ?, body = ?, updated_at = ? WHERE id = ?"
        )
        .run(
          patch.name ?? current.name,
          patch.description ?? current.description,
          patch.body ?? current.body,
          after(current.updated_at),
          id
        );
      return this.skill(id)!;
    });
  }

  deleteSkill(id: string): void {
    this.db.prepare("DELETE FROM skill WHERE id = ?").run(id);
  }

  // Routines

  routines(user: string): Routine[] {
    return (
      this.db
        .prepare("SELECT * FROM routine WHERE user_id = ? ORDER BY name")
        .all(user) as RoutineRecord[]
    ).map(toRoutine);
  }

  routine(id: string): Routine | undefined {
    const r = this.db.prepare("SELECT * FROM routine WHERE id = ?").get(id) as
      RoutineRecord | undefined;
    return r && toRoutine(r);
  }

  addRoutine(
    r: Pick<Routine, "user_id" | "book_id" | "name" | "prompt" | "schedule" | "events" | "max_usd">,
    nextRun: string | null
  ): Routine {
    const id = newId();
    const stamp = now();
    this.db
      .prepare(
        `INSERT INTO routine (id, user_id, book_id, name, prompt, schedule, events, max_usd, next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        r.user_id,
        r.book_id,
        r.name,
        r.prompt,
        r.schedule ? JSON.stringify(r.schedule) : null,
        JSON.stringify(r.events),
        r.max_usd,
        nextRun,
        stamp,
        stamp
      );
    return this.routine(id)!;
  }

  editRoutine(
    id: string,
    patch: Partial<
      Pick<Routine, "name" | "prompt" | "schedule" | "events" | "max_usd" | "paused" | "book_id">
    > & { updated_at: string },
    nextRun: (r: Routine) => string | null
  ): Routine {
    return transaction(this.db, () => {
      const current = this.routine(id);
      if (!current || current.updated_at !== patch.updated_at)
        throw new StaleVersion("the routine changed since it was read");
      const next: Routine = { ...current, ...patch };
      if (patch.paused === false) next.failures = 0;
      this.db
        .prepare(
          `UPDATE routine SET name = ?, prompt = ?, schedule = ?, events = ?, max_usd = ?, paused = ?,
             failures = ?, book_id = ?, next_run_at = ?, updated_at = ? WHERE id = ?`
        )
        .run(
          next.name,
          next.prompt,
          next.schedule ? JSON.stringify(next.schedule) : null,
          JSON.stringify(next.events),
          next.max_usd,
          next.paused ? 1 : 0,
          next.failures,
          next.book_id,
          nextRun(next),
          after(current.updated_at),
          id
        );
      return this.routine(id)!;
    });
  }

  deleteRoutine(id: string): void {
    this.db.prepare("DELETE FROM routine WHERE id = ?").run(id);
  }

  /** Routines whose schedule says now (at or before `at`), not paused. */
  dueRoutines(at: string): Routine[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM routine WHERE paused = 0 AND next_run_at IS NOT NULL AND next_run_at <= ?"
        )
        .all(at) as RoutineRecord[]
    ).map(toRoutine);
  }

  /** Routines that run after `event` in `book` (theirs, or any book's), not paused. */
  routinesAfter(event: EventName, book: string): Routine[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM routine WHERE paused = 0 AND (book_id = ? OR book_id IS NULL)
             AND EXISTS (SELECT 1 FROM json_each(routine.events) WHERE value = ?)`
        )
        .all(book, event) as RoutineRecord[]
    ).map(toRoutine);
  }

  /** Gather an event for a routine's next run; the events gathered so far. */
  gather(id: string, event: unknown): unknown[] {
    return transaction(this.db, () => {
      const r = this.db.prepare("SELECT pending FROM routine WHERE id = ?").get(id) as
        { pending: string | null } | undefined;
      const pending = [...(r?.pending ? (JSON.parse(r.pending) as unknown[]) : []), event];
      this.db
        .prepare("UPDATE routine SET pending = ? WHERE id = ?")
        .run(JSON.stringify(pending), id);
      return pending;
    });
  }

  /** The events gathered for a routine's run, cleared. */
  takeGathered(id: string): unknown[] {
    return transaction(this.db, () => {
      const r = this.db.prepare("SELECT pending FROM routine WHERE id = ?").get(id) as
        { pending: string | null } | undefined;
      this.db.prepare("UPDATE routine SET pending = NULL WHERE id = ?").run(id);
      return r?.pending ? (JSON.parse(r.pending) as unknown[]) : [];
    });
  }

  /** Whether the routine already ran for this (a budget past its target, this period); marks
   * it so. The last 100 are kept. */
  fireOnce(id: string, key: string): boolean {
    return transaction(this.db, () => {
      const r = this.db.prepare("SELECT fired FROM routine WHERE id = ?").get(id) as
        { fired: string } | undefined;
      const fired = r ? (JSON.parse(r.fired) as string[]) : [];
      if (fired.includes(key)) return false;
      this.db
        .prepare("UPDATE routine SET fired = ? WHERE id = ?")
        .run(JSON.stringify([...fired, key].slice(-100)), id);
      return true;
    });
  }

  /** Every routine that runs after an event of this kind, not paused (the hourly budget check). */
  routinesFor(event: EventName): Routine[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM routine WHERE paused = 0 AND EXISTS (SELECT 1 FROM json_each(routine.events) WHERE value = ?)"
        )
        .all(event) as RoutineRecord[]
    ).map(toRoutine);
  }

  /** A routine's next time, set before its run starts. */
  reschedule(id: string, nextRun: string | null): void {
    this.db.prepare("UPDATE routine SET next_run_at = ? WHERE id = ?").run(nextRun, id);
  }

  /** A run's outcome: when, its next time, and failures in a row (three pause it). */
  ran(id: string, ok: boolean, nextRun: string | null): Routine | undefined {
    const current = this.routine(id);
    if (!current) return undefined;
    const failures = ok ? 0 : current.failures + 1;
    this.db
      .prepare(
        "UPDATE routine SET last_run_at = ?, next_run_at = ?, failures = ?, paused = ? WHERE id = ?"
      )
      .run(now(), nextRun, failures, current.paused || failures >= 3 ? 1 : 0, id);
    return this.routine(id);
  }

  // Notices

  notify(n: Omit<Notice, "id" | "read" | "created_at"> & { user_id: string }): Notice {
    const id = newId();
    const stamp = now();
    this.db
      .prepare(
        `INSERT INTO notice (id, user_id, kind, text, chat_id, memory_id, book_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, n.user_id, n.kind, n.text, n.chat_id, n.memory_id, n.book_id, stamp, stamp);
    return this.notices(n.user_id, { all: true }).find((x) => x.id === id)!;
  }

  notices(user: string, { all = false } = {}): Notice[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM notice WHERE user_id = ? AND (? OR read = 0) ORDER BY created_at DESC LIMIT 100`
        )
        .all(user, all ? 1 : 0) as (Omit<Notice, "read"> & { read: number })[]
    ).map((n) => ({
      id: n.id,
      kind: n.kind,
      text: n.text,
      chat_id: n.chat_id,
      memory_id: n.memory_id,
      book_id: n.book_id,
      read: n.read === 1,
      created_at: n.created_at,
    }));
  }

  readNotice(user: string, id: string | null): void {
    this.db
      .prepare(
        "UPDATE notice SET read = 1, updated_at = ? WHERE user_id = ? AND (? IS NULL OR id = ?)"
      )
      .run(now(), user, id, id);
  }

  // Learning: the nightly look back

  /** People with finished chats the look back hasn't read. */
  peopleToReflect(): string[] {
    return (
      this.db
        .prepare(
          `SELECT DISTINCT user_id FROM chat WHERE reflected_at IS NULL AND state = 'idle'
             AND operation = 'chat' AND last_seq > 0`
        )
        .all() as { user_id: string }[]
    ).map((r) => r.user_id);
  }

  /** A person's finished chats the look back hasn't read, oldest first. */
  unreflected(user: string, limit = 20): Chat[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM chat WHERE user_id = ? AND reflected_at IS NULL AND state = 'idle'
             AND operation = 'chat' AND last_seq > 0 ORDER BY last_at LIMIT ?`
        )
        .all(user, limit) as ChatRecord[]
    ).map(toChat);
  }

  markReflected(ids: string[]): void {
    const stamp = now();
    for (const id of ids)
      this.db.prepare("UPDATE chat SET reflected_at = ? WHERE id = ?").run(stamp, id);
  }

  // People, as auth said on their latest request

  rememberPerson(user: string, headers: Record<string, string>): void {
    const stamp = now();
    this.db
      .prepare(
        `INSERT INTO person (user_id, headers, created_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET headers = excluded.headers, updated_at = excluded.updated_at
         WHERE person.headers != excluded.headers`
      )
      .run(user, JSON.stringify(headers), stamp, stamp);
  }

  personHeaders(user: string): Record<string, string> {
    const r = this.db.prepare("SELECT headers FROM person WHERE user_id = ?").get(user) as
      { headers: string } | undefined;
    return r ? (JSON.parse(r.headers) as Record<string, string>) : {};
  }

  getState(key: string): string | null {
    const r = this.db.prepare("SELECT value FROM lu_state WHERE key = ?").get(key) as
      { value: string } | undefined;
    return r?.value ?? null;
  }

  setState_(key: string, value: string): void {
    const stamp = now();
    this.db
      .prepare(
        `INSERT INTO lu_state (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, stamp, stamp);
  }

  /** Routines with events gathered, whose last run was before `before` (or never). */
  routinesGathered(before: string): Routine[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM routine WHERE paused = 0 AND pending IS NOT NULL AND (last_run_at IS NULL OR last_run_at <= ?)"
        )
        .all(before) as RoutineRecord[]
    ).map(toRoutine);
  }

  // A person's account deleted

  forgetUser(user: string): string[] {
    return transaction(this.db, () => {
      const files = (
        this.db.prepare("SELECT id FROM lu_file WHERE user_id = ?").all(user) as { id: string }[]
      ).map((f) => f.id);
      for (const sql of [
        "DELETE FROM chat WHERE user_id = ?",
        "DELETE FROM lu_file WHERE user_id = ?",
        "DELETE FROM memory WHERE user_id = ? AND book_id IS NULL",
        "DELETE FROM skill WHERE user_id = ? AND book_id IS NULL",
        "DELETE FROM routine WHERE user_id = ?",
        "DELETE FROM notice WHERE user_id = ?",
        "DELETE FROM person WHERE user_id = ?",
      ])
        this.db.prepare(sql).run(user);
      return files;
    });
  }

  /** Forget a book (deleted): its memories and skills, and routines for it. */
  forgetBook(book: string): void {
    for (const sql of [
      "DELETE FROM memory WHERE book_id = ?",
      "DELETE FROM skill WHERE book_id = ?",
      "DELETE FROM routine WHERE book_id = ?",
      "DELETE FROM guidance_adopted WHERE book_id = ?",
    ])
      this.db.prepare(sql).run(book);
  }
}
