/**
 * Covers (2026-12-31): each day a budget would have ended below zero, and what covered it,
 * worked out by the ledger (Unallocated, unless moves into it that day did). What's kept here is
 * the book's say that Unallocated's cover is right: confirming one, which holds while the amount
 * is what was confirmed. Until then it waits in the Covers queue.
 */
import type { components } from "@luminous-money/ledger-client";

export type BookCover = components["schemas"]["Cover"] & {
  /** Unallocated put something in, and nobody has said that's right: in the queue. Never a muted
   * fund's, nor one from before there was a queue. */
  unconfirmed: boolean;
};

/** Confirming one: which, and the `unallocated` amount read, so one that's changed is refused. */
export type CoverConfirmation = { fund: string; date: string; amount: string };

export const coverKey = (c: { fund: string; date: string }) => `${c.fund}:${c.date}`;
