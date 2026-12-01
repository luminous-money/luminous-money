/**
 * Learning (Kael, 2026-12-01): each night, Lu looks back at each person's chats it hasn't read
 * yet (never the same chat twice) and records what would help later ones: memories (the
 * person's, or a book's) and skills. What it learns is told as a notice ("Lu learned: …"), with
 * no confirmation asked: the person deletes what they don't want.
 *
 * The look back is a chat of its own (`operation: reflect`, not listed), on the person's key,
 * where only reading and recording memories and skills are allowed: it changes nothing in books.
 */
import type { AiPort } from "./ai.js";
import type { Chat, ChatEvent, LuDb } from "./db.js";
import { memoriesText } from "./prompt.js";
import type { Person, Runner } from "./runner.js";

/** The tools a look back may use: reading, and memories and skills. */
export const REFLECT_TOOLS = new Set([
  "load_skill",
  "read_books",
  "read_memories",
  "read_skills",
  "write_remember",
  "write_edit_memory",
  "delete_memory",
  "write_add_skill",
  "write_edit_skill",
]);

/** At most this much of a chat, and of all of them, goes in a look back (characters). */
const PER_CHAT = 6_000;
const IN_ALL = 60_000;

type Block = { type: string; text?: string; name?: string };
const textOf = (content: unknown) =>
  typeof content === "string"
    ? content
    : (content as Block[])
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("\n");

/** A chat, compactly: what the person said, what Lu said and did, their 👍/👎. */
export function chatText(chat: Chat, events: ChatEvent[]): string {
  const lines = [`## "${chat.title}" (${chat.last_at.slice(0, 10)}, chat ${chat.id})`];
  for (const e of events) {
    if (e.kind === "message") {
      const m = e.payload as { role: string; content: unknown };
      if (m.role === "user") {
        const said = textOf(m.content).trim();
        if (said) lines.push(`Person: ${said}`);
      } else if (m.role === "assistant") {
        const said = textOf(m.content).trim();
        if (said)
          lines.push(
            `Lu: ${said}${e.feedback === 1 ? " [the person liked this]" : e.feedback === -1 ? " [the person disliked this]" : ""}`
          );
      }
    } else if (e.kind === "action") lines.push(`Lu did: ${(e.payload as { line: string }).line}`);
    else if (e.kind === "error") lines.push(`Error: ${(e.payload as { detail: string }).detail}`);
  }
  const text = lines.join("\n");
  return text.length > PER_CHAT ? `${text.slice(0, PER_CHAT)}\n…(cut)` : text;
}

export class Reflect {
  constructor(private readonly deps: { db: LuDb; runner: Runner; ai: AiPort }) {}

  /** Look back at everyone's chats not read yet; resolves when every look back is done. */
  async everyone(): Promise<void> {
    for (const user of this.deps.db.peopleToReflect()) await this.person(user);
  }

  /** One person's look back. */
  async person(user: string): Promise<{ learned: number } | null> {
    const { db, runner, ai } = this.deps;
    if (!(await ai.settings(user))?.ready) return null;
    const chats = db.unreflected(user);
    if (!chats.length) return null;
    let budget = IN_ALL;
    const included: Chat[] = [];
    const texts: string[] = [];
    for (const chat of chats) {
      const text = chatText(chat, db.events(chat.id));
      if (text.length > budget && included.length) break;
      budget -= text.length;
      included.push(chat);
      texts.push(text);
    }
    const books = [...new Set(included.flatMap((c) => c.books))];
    const known = db.memories(user, books);
    const look = db.createChat(user, "Looking back", { operation: "reflect" });
    db.append(look.id, "message", {
      role: "user",
      content: [
        {
          type: "text",
          text: [
            "Look back at these chats the person had with you since the last look back, and record what would help later chats:",
            "- a lasting fact about how they keep a book (a book's memory: write_remember with scope book), or how they like you to work (their own: scope me);",
            "- a skill, when they walked you through the same multi-step task more than once.",
            "Don't repeat a memory that's already there (below); change it instead if it's out of date. Don't record what's already in the books, or what mattered only to one chat. Most chats teach nothing lasting: recording nothing is fine. End with one short line saying what you recorded.",
            "",
            memoriesText(known, new Map()),
            "",
            ...texts,
          ].join("\n"),
        },
      ],
    });
    const outcome = await runner.run(
      look,
      { id: user, headers: db.personHeaders(user) } as Person,
      {
        operation: "reflect",
      }
    );
    // Read even if it stopped short: what it recorded stays, and the chats aren't read again.
    db.markReflected(included.map((c) => c.id));
    const learned = db.memoriesFrom(look.id);
    for (const m of learned)
      db.notify({
        user_id: user,
        kind: "learning",
        text: `Lu learned: ${m.text}`,
        chat_id: look.id,
        memory_id: m.id,
        book_id: m.book_id,
      });
    if (!outcome.ok) console.warn(`user ${user}: the look back stopped: ${outcome.detail}`);
    return { learned: learned.length };
  }
}
