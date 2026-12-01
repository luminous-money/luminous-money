/**
 * What the request being answered came through (attribution, Lu's milestone): its
 * `X-Acting-Via`, kept for the request's length so every call `app` makes to the ledger on its
 * behalf passes it on, without each route handing it along. Work `app` does by itself (a
 * schedule, a bank sync) has none.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const store = new AsyncLocalStorage<string | undefined>();

/** Run `work` as coming through `via`. */
export const actingVia = <T>(via: string | undefined, work: () => T): T => store.run(via, work);

/** The `X-Acting-Via` header for calls made now, if the request said one. */
export function viaHeader(): Record<string, string> {
  const via = store.getStore();
  return via ? { "X-Acting-Via": via } : {};
}
