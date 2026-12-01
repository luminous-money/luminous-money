/**
 * What Lu writes, read for the panel: its Markdown (a small, safe part of it: no HTML, and only
 * links into the app are links), its `lu://` links (chips that open what they name), and the page
 * each route is when a page doesn't say (`usePageContext`).
 */
import type { Page } from "./lu.js";

/** Where an `lu://kind/book/ref` link goes in the app, and what kind of thing it is. Null for
 * anything else (other links aren't links: text from outside could have put them there). */
export function linkTarget(href: string): { path: string; kind: string } | null {
  const m = /^lu:\/\/([a-z]+)\/([^/]+)(?:\/(.*))?$/.exec(href.trim());
  if (!m) return null;
  const [, kind, rawBook, rawRef = ""] = m;
  let book: string;
  let ref: string;
  try {
    book = encodeURIComponent(decodeURIComponent(rawBook!));
    ref = decodeURIComponent(rawRef);
  } catch {
    return null;
  }
  const at = (path: string) => ({ path: `/books/${book}${path}`, kind: kind! });
  const one = encodeURIComponent(ref);
  switch (kind) {
    case "account":
      return ref ? at(`/accounts/${ref}`) : null;
    case "transaction":
      return ref ? at(`/transactions/${one}`) : null;
    case "fund":
    case "budget":
    case "goal":
      return ref ? at(`/funds/${one}`) : null;
    case "tag":
      return ref ? at(`/transactions?tag=${encodeURIComponent(ref.replace(/^#/, ""))}`) : null;
    case "rule":
      return ref ? at(`/rules/${one}`) : null;
    case "schedule":
      return ref ? at(`/schedules/${one}`) : null;
    case "loan":
      return ref ? at(`/loans/${one}`) : null;
    case "page": {
      const path = ref.replace(/^\/+/, "");
      if (/^(https?:|\/\/)|\.\./.test(path)) return null;
      return at(path ? `/${path}` : "");
    }
    default:
      return null;
  }
}

/** A piece of a line: text, bold, italic, code, or a link. */
export type Inline =
  | { type: "text"; text: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; text: string; path: string; kind: string };

/** A block: a paragraph, a heading, a list, a code block. */
export type MarkBlock =
  | { type: "p"; children: Inline[] }
  | { type: "h"; level: number; children: Inline[] }
  | { type: "ul" | "ol"; items: Inline[][] }
  | { type: "pre"; text: string };

/** A line's inline Markdown: **bold**, *italic*, `code`, [text](lu://…). */
export function inline(text: string): Inline[] {
  const out: Inline[] = [];
  const pattern =
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index! > last) out.push({ type: "text", text: text.slice(last, m.index) });
    const token = m[0];
    if (m[1]) out.push({ type: "code", text: token.slice(1, -1) });
    else if (m[2]) out.push({ type: "strong", children: inline(token.slice(2, -2)) });
    else if (m[3]) out.push({ type: "em", children: inline(token.slice(1, -1)) });
    else {
      const [, label, href] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token)!;
      const target = linkTarget(href!);
      out.push(
        target
          ? { type: "link", text: label!, ...target }
          : { type: "text", text: `${label} (${href})` }
      );
    }
    last = m.index! + token.length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

/** Markdown's blocks, as Lu writes them. */
export function markdown(text: string): MarkBlock[] {
  const blocks: MarkBlock[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "p", children: inline(para.join("\n")) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^```/.test(line)) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !/^```/.test(lines[i]!)) code.push(lines[i]!);
      blocks.push({ type: "pre", text: code.join("\n") });
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: "h", level: heading[1]!.length, children: inline(heading[2]!) });
      continue;
    }
    const bullet = /^\s*([-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      flush();
      const type = /\d/.test(bullet[1]!) ? "ol" : "ul";
      const prev = blocks.at(-1);
      const item = inline(bullet[2]!);
      if (prev && prev.type === type) prev.items.push(item);
      else blocks.push({ type, items: [item] });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

const TITLES: [RegExp, string][] = [
  [/^\/books\/[^/]+\/?$/, "Home"],
  [/^\/books\/[^/]+\/review/, "Review"],
  [/^\/books\/[^/]+\/transactions\/new/, "New transaction"],
  [/^\/books\/[^/]+\/transactions\/[^/]+/, "a transaction's page"],
  [/^\/books\/[^/]+\/transactions/, "Transactions"],
  [/^\/books\/[^/]+\/accounts\/new/, "New account"],
  [/^\/books\/[^/]+\/accounts\/import/, "Import a chart of accounts"],
  [/^\/books\/[^/]+\/accounts\/[^/]+\/reconcile/, "Reconcile"],
  [/^\/books\/[^/]+\/accounts\/[^/]+\/edit/, "an account's settings"],
  [/^\/books\/[^/]+\/accounts\/[^/]+\/trade/, "Trade"],
  [/^\/books\/[^/]+\/accounts\/[^/]+/, "an account's ledger"],
  [/^\/books\/[^/]+\/accounts/, "Accounts"],
  [/^\/books\/[^/]+\/budgets/, "Budgets"],
  [/^\/books\/[^/]+\/goals/, "Goals"],
  [/^\/books\/[^/]+\/funds\/[^/]+/, "a budget's or goal's page"],
  [/^\/books\/[^/]+\/reports/, "Reports"],
  [/^\/books\/[^/]+\/rules/, "Rules"],
  [/^\/books\/[^/]+\/schedules/, "Schedules"],
  [/^\/books\/[^/]+\/loans/, "Loans"],
  [/^\/books\/[^/]+\/import/, "Import"],
  [/^\/books\/[^/]+\/receipt/, "Capture receipt"],
  [/^\/books\/[^/]+\/ai/, "the AI page"],
  [/^\/books\/[^/]+\/notifications/, "Notifications"],
  [/^\/books\/[^/]+\/connections/, "Bank connections"],
  [/^\/books\/[^/]+\/sharing/, "Sharing"],
  [/^\/books\/[^/]+\/amazon/, "Amazon"],
  [/^\/books\/[^/]+\/commodities/, "Commodities"],
  [/^\/books\/[^/]+\/migrate/, "Migrate"],
  [/^\/books$/, "Manage books"],
  [/^\/account/, "their account"],
  [/^\/lu/, "Lu's settings"],
];

/** The page a path is, when the page itself doesn't say (`usePageContext`). */
export function pageFromPath(
  path: string,
  search: string,
  books: { id: string; name: string }[]
): Page {
  const book = /^\/books\/([^/]+)/.exec(path)?.[1];
  const id = book ? decodeURIComponent(book) : null;
  const title = TITLES.find(([re]) => re.test(path))?.[1] ?? "a page of the app";
  const subject = /^\/books\/[^/]+\/accounts\/([^/]+)$/.exec(path)
    ? { kind: "account", ref: decodeURIComponent(path.split("/")[4]!) }
    : /^\/books\/[^/]+\/transactions\/([^/]+)$/.exec(path) && !path.endsWith("/new")
      ? { kind: "transaction", ref: decodeURIComponent(path.split("/")[4]!) }
      : /^\/books\/[^/]+\/funds\/([^/]+)$/.exec(path)
        ? { kind: "fund", ref: decodeURIComponent(path.split("/")[4]!) }
        : null;
  return {
    book: id,
    book_name: books.find((b) => b.id === id)?.name ?? null,
    title,
    path: search ? `${path}?${search}` : path,
    subject,
  };
}
