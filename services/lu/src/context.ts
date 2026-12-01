/**
 * What Lu is told at a turn's start, beside the person's message: one system message (the
 * API's: one per turn, right after the person's message), with only what's new since the last.
 *
 * - The first turn: who the person is, the date, their skills, the working set, and the
 *   memories in play (theirs, and the page's book's).
 * - Any turn: the page, when it changed; the date, when it changed; what changed in the working
 *   set since; a book's memories the first time the chat is in that book.
 */
import type { Context } from "@luminous-money/tools";

import type { Chat, LuDb } from "./db.js";
import {
  MEMORY_BUDGET,
  memoriesText,
  pageLine,
  skillsText,
  workingSetText,
  type Page,
} from "./prompt.js";
import { today } from "./schedule.js";

/** What Lu was last told, kept on the chat. */
type Told = { page: Page | null; date: string | null; books: string[] };

const told = (raw: string | null): Told => {
  try {
    const t = JSON.parse(raw ?? "") as Partial<Told>;
    return { page: t.page ?? null, date: t.date ?? null, books: t.books ?? [] };
  } catch {
    return { page: null, date: null, books: [] };
  }
};

export async function turnContext({
  db,
  services,
  chat,
  user,
  name,
  page,
  first,
}: {
  db: LuDb;
  services: Context;
  chat: Chat;
  user: string;
  /** The person's name, if known. */
  name: string | null;
  page: Page | null;
  first: boolean;
}): Promise<string | null> {
  const last = told(db.page(chat.id));
  const who = name ?? "The person";
  const books = (await services.ledger.get("/books").catch(() => [])) as {
    id: string;
    name: string;
    role: string | null;
  }[];
  const names = new Map(books.map((b) => [b.id, b.name]));
  const book = page?.book ?? last.page?.book ?? null;
  let zone: string | null = null;
  if (book)
    zone =
      (
        (await services.app
          .get(`/books/${encodeURIComponent(book)}/settings`)
          .catch(() => null)) as {
          time_zone?: string | null;
        } | null
      )?.time_zone ?? null;
  const date = today(zone);
  const parts: string[] = [];

  if (first) {
    parts.push(
      `${who} is talking with you.${books.length ? ` Their books: ${books.map((b) => `${b.name} (${b.id}, ${b.role ?? "member"})`).join("; ")}.` : ""}`
    );
    const skills = skillsText(
      db.skills(
        user,
        books.map((b) => b.id)
      )
    );
    if (skills) parts.push(skills);
    parts.push(workingSetText(db.items(chat.id)));
  }
  if (date !== last.date) parts.push(`Today is ${date}${zone ? ` (${zone})` : ""}.`);
  const pageChanged = JSON.stringify(page) !== JSON.stringify(last.page);
  if (page && pageChanged) parts.push(pageLine(who, page));
  else if (!page && first) parts.push(`${who} isn't on a page of the app (a routine's run).`);

  const notes = db.takeNotes(chat.id);
  if (notes.length) parts.push(...notes);

  // Memories: the person's on the first turn, and each book's the first time the chat is in it.
  const newBooks = book && !last.books.includes(book) ? [book] : [];
  const memories = db
    .memories(user, newBooks)
    .filter((m) => (m.book_id ? newBooks.includes(m.book_id) : first));
  if (memories.length) {
    let text = memoriesText(memories, names);
    if (text.length > MEMORY_BUDGET)
      text = `${text.slice(0, MEMORY_BUDGET)}\n…(more: read_memories)`;
    parts.push(text);
  }

  db.setPage(
    chat.id,
    JSON.stringify({
      page: page ?? last.page,
      date,
      books: [...last.books, ...newBooks],
    } satisfies Told)
  );
  return parts.length ? parts.join("\n\n") : null;
}
