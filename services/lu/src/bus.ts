/**
 * What happens in a chat, live, for the panels following it (server-sent events): each stored
 * event as it's added, the model's text as it's written (not stored: the step's message is, once
 * it's done), and whether a turn is running. In memory: one process, as `lu` is.
 */
import type { ChatEvent } from "./db.js";

export type Live =
  | { type: "event"; event: ChatEvent }
  | { type: "delta"; text: string }
  | { type: "state"; state: "idle" | "running" };

export class Bus {
  private readonly listeners = new Map<string, Set<(live: Live) => void>>();

  /** Follow a chat; returns how to stop. */
  subscribe(chat: string, listener: (live: Live) => void): () => void {
    const set = this.listeners.get(chat) ?? new Set();
    set.add(listener);
    this.listeners.set(chat, set);
    return () => {
      set.delete(listener);
      if (!set.size) this.listeners.delete(chat);
    };
  }

  publish(chat: string, live: Live): void {
    for (const listener of this.listeners.get(chat) ?? []) listener(live);
  }

  /** How many are following, all chats together (for /health). */
  get followers(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
}
