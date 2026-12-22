/**
 * The shops service (Amazon orders), as the user: its connection's state, to say in Notifications
 * when Amazon wants a person or shows a card the book hasn't chosen about, and its sync, for the morning's (orders/sync.ts); and an order's
 * invoice, to attach (HSA tracking). `shops` hands the charges it reads back through
 * `POST /books/:book/orders` (orders/routes.ts).
 */
import type { Notification } from "../shared/notifications.js";
import type { FileIn } from "./images.js";

/** A book's Amazon connection, as much of it as `app` uses. */
export type ShopConnection = {
  has_password: boolean;
  status: "new" | "ok" | "login" | "failed";
  status_detail: string | null;
  last_sync_at: string | null;
  updated_at: string | null;
  /** Last fours: only charges on these (every card's, if none is), never on those excluded. */
  include_cards: string[];
  exclude_cards: string[];
  /** The cards syncs have seen on Amazon, each with when one first did. */
  cards: {
    last4: string;
    label: string | null;
    last_seen: string | null;
    first_seen: string | null;
  }[];
};

export interface ShopsPort {
  /** The book's Amazon connection; null if it has none, or shops can't be reached. */
  amazon(book: string): Promise<ShopConnection | null>;
  /** Start a sync (it runs in the background, and hands its charges back). */
  sync(book: string): Promise<void>;
  /** An order's invoice as its shop's reader keeps it (a PDF); null if it has none. */
  invoice(book: string, shop: string, order: string): Promise<FileIn | null>;
  /** An order's invoice, read from the shop now if it isn't kept (Attach invoice): a login and
   * a page or two, so up to a few minutes. Throws with the reader's reason. */
  fetchInvoice(book: string, shop: string, order: string): Promise<FileIn>;
  /** Forget the user's shop sign-ins (their account is being deleted). */
  forgetUser(): Promise<void>;
}

export function httpShops(baseUrl: string, userId: string): ShopsPort {
  const call = (path: string, init: RequestInit = {}, timeout = 10_000) =>
    fetch(`${baseUrl}/api/shops/v1${path}`, {
      ...init,
      headers: { "X-User-Id": userId, ...init.headers },
      signal: AbortSignal.timeout(timeout),
    });
  return {
    async amazon(book) {
      try {
        const response = await call(`/books/${encodeURIComponent(book)}/amazon`);
        if (!response.ok) return null;
        const c = (await response.json()) as ShopConnection;
        return c.updated_at ? c : null;
      } catch {
        return null;
      }
    },
    async sync(book) {
      const response = await call(`/books/${encodeURIComponent(book)}/amazon/sync`, {
        method: "POST",
      });
      // 409: one's running already, which is as good.
      if (!response.ok && response.status !== 409)
        throw new Error(`shops said ${response.status} starting the sync`);
    },
    async forgetUser() {
      const response = await call("/me", { method: "DELETE" });
      if (!response.ok) throw new Error(`shops said ${response.status}`);
    },
    async fetchInvoice(book, shop, order) {
      if (shop !== "amazon") throw new Error(`invoices come from Amazon only, not ${shop}`);
      let response: Response;
      try {
        response = await call(
          `/books/${encodeURIComponent(book)}/amazon/orders/${encodeURIComponent(order)}/invoice`,
          { method: "POST" },
          5 * 60_000
        );
      } catch (error) {
        throw new Error(
          error instanceof Error && error.name === "TimeoutError"
            ? "Amazon took too long; try again"
            : "Amazon's reader couldn't be reached"
        );
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { detail?: unknown };
        throw new Error(
          typeof body.detail === "string" ? body.detail : `Amazon's reader said ${response.status}`
        );
      }
      return {
        name: `Amazon order ${order}.pdf`,
        type: "application/pdf",
        bytes: new Uint8Array(await response.arrayBuffer()),
      };
    },
    async invoice(book, shop, order) {
      if (shop !== "amazon") return null;
      const response = await call(
        `/books/${encodeURIComponent(book)}/amazon/orders/${encodeURIComponent(order)}/invoice`
      );
      if (response.status === 404) return null;
      if (!response.ok)
        throw new Error(`shops said ${response.status} for order ${order}'s invoice`);
      return {
        name: `Amazon order ${order}.pdf`,
        type: "application/pdf",
        bytes: new Uint8Array(await response.arrayBuffer()),
      };
    },
  };
}

/** Amazon wanting a person to log in again (a new code, a captcha, a changed password), which
 * goes once a sync gets in; and each card Amazon shows that's neither included nor excluded while
 * some are included (a replacement card, say), whose charges are being left out unseen: it goes
 * once the card is chosen about on the Amazon page (2026-12-18). */
export async function shopNotifications(shops: ShopsPort, book: string): Promise<Notification[]> {
  const c = await shops.amazon(book);
  if (!c) return [];
  return [...loginNotification(c, book), ...newCards(c, book)];
}

function newCards(c: ShopConnection, book: string): Notification[] {
  const include = c.include_cards ?? [];
  const chosen = new Set([...include, ...(c.exclude_cards ?? [])]);
  // With none included every card's charges are read: nothing's left out.
  if (include.length === 0) return [];
  return (c.cards ?? [])
    .filter((card) => !chosen.has(card.last4))
    .map((card) => ({
      id: `shop-card:amazon:${card.last4}`,
      kind: "shop-card" as const,
      added: card.first_seen ?? c.last_sync_at ?? new Date().toISOString(),
      dismissable: false,
      title: `Amazon shows a new card: ${card.label ?? `the card ending ${card.last4}`}`,
      detail:
        `Its charges${card.last_seen ? ` (the latest on ${card.last_seen})` : ""} aren't read into ` +
        "the book: only the cards included are. Include it if it's this book's (a replacement " +
        "card, say), and add it to the card account it's paid from; or exclude it.",
      href: `/books/${book}/amazon`,
    }));
}

function loginNotification(c: ShopConnection, book: string): Notification[] {
  if (c.status !== "login") return [];
  return [
    {
      id: "shop-login:amazon",
      kind: "shop-login",
      added: c.last_sync_at ?? c.updated_at ?? new Date().toISOString(),
      dismissable: false,
      title: "Amazon wants you to log in again",
      detail: `Its charges aren't being read until then. Amazon said: ${c.status_detail ?? "nothing more"}`,
      href: `/books/${book}/amazon`,
    },
  ];
}
