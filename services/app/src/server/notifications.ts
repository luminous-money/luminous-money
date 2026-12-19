/**
 * Notifications (Funds B): the queue the bell opens. A notification that waits on a condition
 * isn't stored: it's read from the condition each time, so a fix made anywhere clears it. What's
 * kept is who dismissed which (`AppDb.dismissed`), for those that can be.
 */
import { createHash } from "node:crypto";

import { formatMoney } from "../shared/decimal.js";
import type { Cover, LedgerPort, Overspent, ShortTransaction } from "./ledger.js";
import { concerns, explainError, isNotice } from "./simplefin/client.js";
import { errorsIn, type SimplefinStore } from "./simplefin/store.js";
import type { Notification } from "../shared/notifications.js";

const said = (n: { number: string; currency: string }) =>
  `${n.number.replace(/^-/, "")} ${n.currency}`;

/** A transaction that takes shares a fund doesn't have, as the queue words it. */
export function needsFund(t: ShortTransaction): Notification {
  const what = t.payee || t.narration || "A transaction";
  const takes = t.takes
    .map((s) => `${said(s.amount)} from ${s.fund}, which is ${said(s.holding)} short`)
    .join("; and ");
  return {
    id: `needs-fund:${t.id}`,
    kind: "needs-fund",
    added: t.added,
    dismissable: false,
    title: "A sale needs a fund",
    detail: `${what} takes ${takes}. Say which fund's shares they are.`,
    transaction_id: t.id,
    date: t.date,
  };
}

/** How long a cover (or an overspend) stays in the queue (Budgets and goals' call 2): older ones
 * are in the fund's history only. */
export const COVER_DAYS = 45;

const dayWords = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

/** Unallocated covering a fund that spending took below zero, as the queue words it: a move
 * from another fund takes its place (Take it from…), and it goes. */
export function covered(c: Cover): Notification {
  const amount = formatMoney(c.amount.number, c.amount.currency);
  return {
    id: `cover:${c.fund}:${c.date}:${c.amount.number}`,
    kind: "cover",
    added: `${c.date}T23:59:59Z`,
    dismissable: true,
    title: `Unallocated covered ${c.fund}`,
    detail: `${c.fund} went ${amount} below zero on ${dayWords(c.date)}, so Unallocated covered it. Take it from another fund instead, or dismiss this to leave it.`,
    date: c.date,
    cover: { fund: c.fund, amount: c.amount },
  };
}

/** Something that left a goal worth less than nothing, as the queue words it: one for each,
 * though the goal was below zero already. A move in that day brings it back (Move money in…), and
 * it goes. */
export function overspent(o: Overspent): Notification {
  const takes = o.takes.map((a) => formatMoney(a.number, a.currency)).join(" and ");
  const left = formatMoney(o.value.number, o.value.currency);
  const what = o.move_id
    ? `Moving ${takes} to ${o.to_fund ?? "another fund"}`
    : `${o.payee || o.narration || "A transaction"} took ${takes} from it and`;
  return {
    id: `overspent:${o.fund}:${o.transaction_id ?? o.move_id}`,
    kind: "overspent",
    added: `${o.date}T23:59:59Z`,
    dismissable: true,
    title: `${o.fund} is overspent`,
    detail: `${what} left it at ${left} on ${dayWords(o.date)}. Move money in from another fund, or dismiss this to leave it.`,
    ...(o.transaction_id ? { transaction_id: o.transaction_id } : {}),
    date: o.date,
    overspent: {
      fund: o.fund,
      short: { number: o.value.number.replace(/^-/, ""), currency: o.value.currency },
    },
  };
}

/** The book's queue, oldest first: what came in short of a share, and covers and overspends of
 * the last `COVER_DAYS` days but those of muted funds. */
export async function notifications(
  ledger: LedgerPort,
  book: string,
  today = new Date().toISOString().slice(0, 10)
): Promise<Notification[]> {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - COVER_DAYS * 864e5)
    .toISOString()
    .slice(0, 10);
  const [short, covers, overspends, listing] = await Promise.all([
    ledger.shortTransactions(book),
    ledger.covers(book, since),
    ledger.overspent(book, since),
    ledger.funds(book),
  ]);
  const muted = new Set(listing.funds.filter((f) => f.muted).map((f) => f.name));
  const found = [
    ...short.map(needsFund),
    ...covers.filter((c) => !muted.has(c.fund)).map(covered),
    ...overspends.filter((o) => !muted.has(o.fund)).map(overspent),
  ];
  return found.sort((a, b) => a.added.localeCompare(b.added));
}

/**
 * What the book's bank feeds need, for `viewer`, for as long as it lasts:
 *
 * - **Each problem** (not the Bridge's notices) its syncs report, where it's for them to see
 *   (`errorsIn`: one naming an account where the account's shared, one about the connection
 *   where it's shared with all its accounts, or to its owner). One a sync stops reporting goes,
 *   and one that comes back is new (its `since`), so a dismissal lasts only while it does. One
 *   naming an account linked here is about that account; anything else is its connection's,
 *   named as Bank connections names it, and links there.
 * - **A new bank account** on a connection shared with all its accounts (one that turned up since
 *   that was chosen), until it's linked somewhere.
 */
export function bankNotifications(
  store: SimplefinStore,
  book: string,
  viewer: string
): Notification[] {
  const links = store.linksIn(book);
  const shares = new Map(store.sharesIn(book).map((s) => [s.connection_id, s]));
  const found: Notification[] = [];
  for (const connectionId of new Set([...shares.keys(), ...links.map((l) => l.connection_id)])) {
    const connection = store.connectionById(connectionId);
    if (!connection) continue;
    const share = shares.get(connectionId);
    const mine = links.filter((l) => l.connection_id === connectionId);
    const href = `/books/${book}/connections?connection=${connectionId}`;
    for (const error of errorsIn(connection, share, viewer)) {
      if (isNotice(error)) continue;
      const since = error.since ?? connection.last_sync_at ?? connection.created_at;
      const about = mine.filter((l) => concerns(error, l));
      const institution = error.account_id
        ? store.account(connectionId, error.account_id)?.institution
        : undefined;
      const digest = createHash("sha256")
        .update(JSON.stringify([since, error.code, error.message, error.account_id]))
        .digest("hex")
        .slice(0, 16);
      found.push({
        id: `bank-feed:${connectionId}:${digest}`,
        kind: "bank-feed",
        added: since,
        dismissable: true,
        title: institution
          ? error.code.startsWith("con.auth")
            ? `${institution} wants you to log in again`
            : `${institution} has a problem`
          : `SimpleFIN ${connectionId.slice(0, 8)} needs attention`,
        detail: explainError(error),
        href,
        accounts: about.map((l) => l.account),
        external: { label: "Open SimpleFIN Bridge", url: "https://bridge.simplefin.org/" },
      });
    }
    if (!share?.all) continue;
    const linked = new Set([
      ...store.links(connectionId).map((l) => l.account_id),
      ...store.attemptsIn(book).map((a) => a.account_id),
    ]);
    for (const account of store.accounts(connectionId)) {
      // New since it was shared all its accounts (or that was last saved): not what was there.
      if (linked.has(account.account_id) || account.created_at <= share.updated_at) continue;
      const name = [account.institution, account.name].filter(Boolean).join(" ");
      found.push({
        id: `bank-account:${connectionId}:${account.account_id}`,
        kind: "bank-account",
        added: account.created_at,
        dismissable: true,
        title: `New at SimpleFIN: ${name}`,
        detail:
          "Its connection is shared with this book, all its accounts. Link it to an account here to bring its transactions in.",
        href,
      });
    }
  }
  return found;
}

/** A batch of receipts that failed (receipt-queue.ts: it stopped twice): its sender's, until
 * they try it again or discard it. Its files are kept, so nothing has to be sent again. */
export function receiptNotifications(
  failed: { id: string; files: number; detail: string; updated_at: string }[]
): Notification[] {
  return failed.map((f) => {
    const them = f.files === 1 ? "it" : "them";
    return {
      id: `receipt-failed:${f.id}`,
      kind: "receipt-failed" as const,
      added: f.updated_at,
      dismissable: false,
      title: f.files === 1 ? "A receipt couldn't be made" : `${f.files} receipts couldn't be made`,
      detail: `Nothing was made from ${them} yet: ${f.detail}. ${f.files === 1 ? "It's" : "They're"} kept: try again (it carries on from where it stopped), or discard ${them}.`,
      receipt_batch: f.id,
    };
  });
}
