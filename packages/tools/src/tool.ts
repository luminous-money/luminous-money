/**
 * A tool: what it's called, its domain (the skill to load first), what it takes, and what it
 * does with the ledger's and `app`'s APIs as the user.
 *
 * Names say what a tool does, so a client can grant by kind (`read_*`): `read_` changes nothing,
 * `write_` adds or changes, `delete_` removes. MCP's annotations say the same.
 */
import type { JsonSchema } from "./schemas.js";
import type { Api } from "./upstream.js";

export const DOMAINS = [
  "base",
  "review",
  "accounts",
  "budgets",
  "reports",
  "funds",
  "investments",
  "loans",
  "schedules",
  "reconciling",
  "receipts",
  "imports",
  "settings",
] as const;
export type Domain = (typeof DOMAINS)[number];

/** Where a tool is offered: the MCP server (outside clients), Lu (the in-app assistant). */
export type Surface = "mcp" | "lu";

/** The services a tool calls, as the user. `ai` only where the surface has it (Lu). */
export type Context = { ledger: Api; app: Api; ai?: Api };
export type Args = Record<string, unknown>;

export type Tool = {
  name: string;
  domain: Domain;
  description: string;
  /** Its arguments' properties (the schema's an object of them). */
  input: Record<string, JsonSchema>;
  required?: string[];
  /** A `write_` that only adds (a new transaction, a price), so it can't lose anything. */
  additive?: boolean;
  /** Where it's offered; every surface unless it says (Lu's config tools are Lu's). */
  surfaces?: Surface[];
  /** What a write did, in a line a person reads under Lu's answer ("Moved 3 transactions to
   * Groceries"); `done` says it from the tool's name otherwise. */
  summarize?: (args: Args, result: unknown) => string;
  run: (ctx: Context, args: Args) => Promise<unknown>;
};

/** Whether `tool` is offered on `surface`. */
export const offeredOn = (tool: Tool, surface: Surface) =>
  !tool.surfaces || tool.surfaces.includes(surface);

/** The domains with a tool on `surface` (the skills it offers). */
export const domainsOn = (tools: Tool[], surface: Surface): Domain[] =>
  DOMAINS.filter((d) => d === "base" || tools.some((t) => t.domain === d && offeredOn(t, surface)));

const PAST: Record<string, string> = {
  add: "Added",
  edit: "Changed",
  set: "Set",
  rename: "Renamed",
  archive: "Archived",
  confirm: "Confirmed",
  move: "Moved",
  star: "Starred",
  apply: "Applied",
  reconcile: "Reconciled",
  run: "Ran",
  sync: "Synced",
  assign: "Assigned",
  reject: "Rejected",
  dismiss: "Dismissed",
  suggest: "Suggested",
  trade: "Traded",
  fetch: "Fetched",
  revalue: "Revalued",
  read: "Read",
  rebase: "Rebased",
  extra: "Recorded an extra",
  remember: "Remembered",
  capture: "Captured",
  import: "Imported",
  attach: "Attached",
};

/** What a write did, in a line: the tool's own `summarize`, or its name in the past tense
 * (`write_edit_transaction` → "Changed transaction"; `delete_rule` → "Deleted rule"). */
export function done(tool: Tool, args: Args, result: unknown): string {
  if (tool.summarize) {
    try {
      return tool.summarize(args, result);
    } catch {
      // fall back to its name
    }
  }
  const [kind, verb = "", ...rest] = tool.name.split("_");
  const what = rest.join(" ");
  if (kind === "delete") return `Deleted ${[verb, what].filter(Boolean).join(" ")}`;
  const past = PAST[verb];
  return past ? `${past} ${what}`.trim() : `${verb} ${what}`.trim();
}

/** A path segment: an account's name has colons, a fund's may have spaces. */
export const seg = (value: unknown) => encodeURIComponent(String(value));

/** `args` without the given keys: what's left is the body. */
export function without(args: Args, ...keys: string[]): Args {
  const out = { ...args };
  for (const key of keys) delete out[key];
  return out;
}
