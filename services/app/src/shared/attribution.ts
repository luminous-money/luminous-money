/**
 * Attribution (Lu's milestone): every write says who it was for and what it came through, as
 * `X-Acting-Via` names it. `auth` stamps the app's, an API token's and a connected app's on every
 * request from outside; Lu sets its own (`lu;chat=<id>`) when it calls inside the stack. The
 * ledger keeps it on each change, `app` on each of its own (its activity).
 */

/** What a change came through, read from `X-Acting-Via`. */
export type Via =
  | { kind: "app" }
  | { kind: "lu"; chat: string | null; routine: string | null }
  | { kind: "mcp"; client: string | null; name: string }
  | { kind: "token"; name: string };

/** `X-Acting-Via` read: `app`, `lu;chat=…`, `mcp;client=…;name=…`, `token;name=…` (values
 * URI-encoded). Null for anything else, or nothing said (a change from before it was kept). */
export function parseVia(via: string | null | undefined): Via | null {
  if (!via) return null;
  const [kind, ...parts] = via.split(";").map((p) => p.trim());
  const fields: Record<string, string> = {};
  for (const part of parts) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    try {
      fields[part.slice(0, at)] = decodeURIComponent(part.slice(at + 1));
    } catch {
      fields[part.slice(0, at)] = part.slice(at + 1);
    }
  }
  if (kind === "app") return { kind: "app" };
  if (kind === "lu")
    return { kind: "lu", chat: fields.chat ?? null, routine: fields.routine ?? null };
  if (kind === "mcp")
    return { kind: "mcp", client: fields.client ?? null, name: fields.name || "a connected app" };
  if (kind === "token") return { kind: "token", name: fields.name || "an API token" };
  return null;
}

/** Lu's via, for its calls inside the stack. */
export const luVia = (chat: string, routine?: string | null) =>
  `lu;chat=${encodeURIComponent(chat)}${routine ? `;routine=${encodeURIComponent(routine)}` : ""}`;

/** Who did it, as a person reads it: "Kael", "Lu for Kael", "Claude for Kael", "Kael's backups
 * token". `name` is the person's (null when unknown: "someone"). */
export function actorName(via: Via | null, name: string | null): string {
  const who = name ?? "someone";
  switch (via?.kind) {
    case "lu":
      return `Lu for ${who}`;
    case "mcp":
      return `${via.name} for ${who}`;
    case "token":
      return `${who}'s ${via.name} token`;
    default:
      return who;
  }
}

/** One change, as `app` answers it: what was done, when, by whom (named), through what. */
export type ChangeView = {
  op: "added" | "changed" | "deleted";
  at: string;
  user_id: string | null;
  /** The person's name, if `app` has seen them. */
  name: string | null;
  via: string | null;
};
