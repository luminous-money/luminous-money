/**
 * Attribution for what `app` keeps (Lu's milestone): every successful change to a rule, a
 * schedule, a loan, the book's settings or an account's file formats is recorded with who it was
 * for and what it came through (`X-Acting-Via`), by one middleware rather than each route. What
 * they change in the ledger (a rule applied, a schedule run) the ledger records itself.
 */
import type { Context, Next } from "hono";

import type { AppDb } from "./db.js";

type Env = { Variables: { user: string } };

/** What a path changes: its kind, its item (if the path names it), and whether it's the thing
 * itself or an action on it. Null for anything not recorded here. */
export function changeOf(
  method: string,
  path: string
): { kind: string; item: string | null; op: "added" | "changed" | "deleted" } | null {
  const m =
    /^\/api\/app\/v1\/books\/[^/]+\/(rules|schedules|loans|settings|profiles)(?:\/([^/]+))?(?:\/([^/]+))?\/?$/.exec(
      path
    );
  if (!m || method === "GET" || method === "HEAD") return null;
  const [, plural, rawItem, action] = m;
  const kind = plural === "settings" || plural === "profiles" ? plural : plural!.slice(0, -1);
  const item = rawItem ? decodeURIComponent(rawItem) : null;
  // Actions on the ledger, recorded there: applying a rule, running schedules, reading a file.
  if (
    action === "apply" ||
    (kind === "schedule" && item === "run") ||
    (kind === "loan" && item === "read")
  )
    return null;
  if (kind === "settings") return { kind, item: null, op: "changed" };
  if (kind === "profiles") return item ? { kind, item, op: "changed" } : null;
  if (!item) return method === "POST" ? { kind, item: null, op: "added" } : null;
  return { kind, item, op: method === "DELETE" && !action ? "deleted" : "changed" };
}

export function recordActivity(db: AppDb) {
  return async (c: Context<Env>, next: Next) => {
    await next();
    const change = changeOf(c.req.method, c.req.path);
    if (!change || c.res.status >= 400) return;
    let item = change.item;
    // Something new: its ID is in what was answered.
    if (!item && change.op === "added")
      item = await c.res
        .clone()
        .json()
        .then((body: unknown) => {
          const id = (body as { id?: unknown } | null)?.id;
          return typeof id === "string" ? id : null;
        })
        .catch(() => null);
    if (!item && change.kind !== "settings") return;
    db.recordActivity({
      book: c.req.param("book")!,
      user: c.get("user"),
      via: c.req.header("x-acting-via") ?? null,
      kind: change.kind,
      item,
      op: change.op,
    });
  };
}
