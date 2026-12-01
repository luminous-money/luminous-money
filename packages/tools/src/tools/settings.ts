/** A book's settings, as Lu changes them (Lu's own: the MCP server leaves settings to the app):
 * its name, time zone and week start, its AI's settings (never its key), and an account's CSV
 * layouts. Sharing, keys, connections and deleting books aren't tools anywhere (Lu's decision 6). */
import { BOOK, ACCOUNT, bool, int, obj, oneOf, str, UPDATED_AT } from "../schemas.js";
import { seg, type Tool } from "../tool.js";

const LU: Tool["surfaces"] = ["lu"];

const noAi = () => {
  throw new Error("the AI service isn't reachable here");
};

export const settingsTools: Tool[] = [
  {
    name: "read_book_settings",
    domain: "settings",
    surfaces: LU,
    description:
      "The book's name and role (yours), its time zone (what 'today' is for its schedules) and " +
      "the day its weeks start (0 Sunday … 6 Saturday), each with the `updated_at` an edit sends.",
    input: { book: BOOK },
    required: ["book"],
    run: async (ctx, { book }) => ({
      book: await ctx.ledger.get(`/books/${seg(book)}`),
      settings: await ctx.app.get(`/books/${seg(book)}/settings`),
    }),
  },
  {
    name: "write_book_settings",
    domain: "settings",
    surfaces: LU,
    description:
      "Change the book's time zone or the day its weeks start (a manager's), against the " +
      "settings' `updated_at`.",
    input: {
      book: BOOK,
      time_zone: str("An IANA time zone, like America/Chicago."),
      week_start: int("0 Sunday … 6 Saturday."),
      updated_at: UPDATED_AT,
    },
    required: ["book", "updated_at"],
    summarize: () => "Changed the book's settings",
    run: (ctx, { book, ...patch }) => ctx.app.patch(`/books/${seg(book)}/settings`, patch),
  },
  {
    name: "write_rename_book",
    domain: "settings",
    surfaces: LU,
    description:
      "Rename the book (a manager's; unique among your books), against its `updated_at`.",
    input: { book: BOOK, name: str("Its new name."), updated_at: UPDATED_AT },
    required: ["book", "name", "updated_at"],
    summarize: (args) => `Renamed the book to ${String(args.name)}`,
    run: (ctx, { book, name, updated_at }) =>
      ctx.ledger.patch(`/books/${seg(book)}`, { name, updated_at }),
  },
  {
    name: "read_ai_settings",
    domain: "settings",
    surfaces: LU,
    description:
      "The book's AI settings: on or off, whether receipts are itemized, whether it may open " +
      "accounts (and how eagerly), whether it suggests tags, and its guidance. Whose key it uses " +
      "is shown, never the key.",
    input: { book: BOOK },
    required: ["book"],
    run: (ctx, { book }) => (ctx.ai ?? noAi()).get(`/books/${seg(book)}/settings`),
  },
  {
    name: "write_ai_settings",
    domain: "settings",
    surfaces: LU,
    description:
      "Change some of the book's AI settings (a manager's), against their `updated_at` (null if " +
      "never saved). Not its key: keys are changed in the app.",
    input: {
      book: BOOK,
      enabled: bool("Whether the book uses AI."),
      itemize: bool("Whether receipts are itemized, a split per line."),
      create_accounts: bool("Whether the AI may open accounts when nothing fits."),
      eagerness: oneOf(["reluctant", "average", "aggressive"], "How eagerly it opens accounts."),
      suggest_tags: bool("Whether it suggests the book's tags."),
      guidance: { type: ["string", "null"], description: "Words for the AI about the accounts." },
      updated_at: { type: ["string", "null"], description: "The `updated_at` you read." },
    },
    required: ["book", "updated_at"],
    summarize: () => "Changed the book's AI settings",
    run: (ctx, { book, ...patch }) =>
      (ctx.ai ?? noAi()).patch(`/books/${seg(book)}/settings`, patch),
  },
  {
    name: "read_csv_layouts",
    domain: "settings",
    surfaces: LU,
    description:
      "An account's CSV layouts: the file formats its bank's exports were recognized in " +
      "(columns, date format, amount columns), oldest first.",
    input: { book: BOOK, account: ACCOUNT },
    required: ["book", "account"],
    run: (ctx, { book, account }) => ctx.app.get(`/books/${seg(book)}/profiles/${seg(account)}`),
  },
  {
    name: "write_csv_layouts",
    domain: "settings",
    surfaces: LU,
    description:
      "Replace an account's CSV layouts with these (each as read_csv_layouts gives them): to fix " +
      "a column or a date format, read them, change the one, and send them all.",
    input: {
      book: BOOK,
      account: ACCOUNT,
      layouts: { type: "array", items: obj({}), description: "Every layout, as read." },
    },
    required: ["book", "account", "layouts"],
    summarize: (args) => `Changed ${String(args.account)}'s CSV layouts`,
    run: (ctx, { book, account, layouts }) =>
      ctx.app.put(`/books/${seg(book)}/profiles/${seg(account)}`, layouts),
  },
];
