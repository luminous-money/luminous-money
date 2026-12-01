/**
 * Who changed something, and through what (attribution, Lu's milestone): "Added by Kael · 26 Oct",
 * "Changed by Lu for Kael · today". Everyone in the book sees it; only the person Lu acted for
 * sees the link to the chat that did it (chats are private).
 */
import { useQuery } from "@tanstack/react-query";

import { actorName, parseVia, type ChangeView } from "../../shared/attribution.js";
import { formatWhen } from "../lib/format.js";
import { useLu } from "../lib/lu.js";
import { useMe } from "../lib/queries.js";
import { apiFetch } from "../lib/session.js";
import { LuMark } from "./Lu.js";

const read = async (url: string): Promise<ChangeView[]> => {
  const response = await apiFetch(url);
  return response.ok ? ((await response.json()) as ChangeView[]) : [];
};

/** A transaction's first and latest change. */
export function TransactionHistory({
  book,
  id,
  version,
}: {
  book: string;
  id: string;
  version: string;
}) {
  const history = useQuery({
    queryKey: ["book", book, "history", id, version],
    queryFn: () =>
      read(
        `/api/app/v1/books/${encodeURIComponent(book)}/transactions/${encodeURIComponent(id)}/history`
      ),
  });
  return <Lines changes={history.data ?? []} />;
}

/** A rule's, a schedule's or a loan's first and latest change, as `app` recorded them. */
export function Activity({
  book,
  kind,
  item,
  version,
}: {
  book: string;
  kind: string;
  item: string;
  version?: string;
}) {
  const history = useQuery({
    queryKey: ["book", book, "activity", kind, item, version ?? null],
    queryFn: () =>
      read(
        `/api/app/v1/books/${encodeURIComponent(book)}/activity?kind=${kind}&item=${encodeURIComponent(item)}`
      ),
  });
  return <Lines changes={history.data ?? []} />;
}

function Lines({ changes }: { changes: ChangeView[] }) {
  if (!changes.length) return null;
  const shown = changes.length > 1 ? [changes[0]!, changes.at(-1)!] : [changes[0]!];
  return (
    <div className="attribution small muted">
      {shown.map((c, i) => (
        <Line key={i} change={c} />
      ))}
    </div>
  );
}

function Line({ change }: { change: ChangeView }) {
  const me = useMe();
  const { openChat, ready } = useLu();
  const via = parseVia(change.via);
  const mine = !!me.data && change.user_id === me.data.id;
  const who = actorName(via, mine ? "you" : change.name);
  const verb = change.op === "added" ? "Added" : change.op === "deleted" ? "Deleted" : "Changed";
  return (
    <p className="attribution-line">
      {via?.kind === "lu" && <LuMark size={14} />} {verb} by {who} · {formatWhen(change.at)}
      {via?.kind === "lu" && via.chat && mine && ready && (
        <>
          {" · "}
          <button type="button" className="link-button" onClick={() => openChat(via.chat!)}>
            see the chat
          </button>
        </>
      )}
    </p>
  );
}
