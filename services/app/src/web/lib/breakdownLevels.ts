/**
 * What the breakdown leaves out, and how many of its categories it shows, at each level it's been
 * drilled to (Kael, 2026-12-15), in the address so it can be shared and a breadcrumb finds a level
 * as it was left:
 *
 *     breakdown[<level>][pg][size]=12
 *     breakdown[<level>][exclude][accounts][]=Expenses:Food
 *     breakdown[<level>][exclude][transactions][]=<id>
 *
 * A level is the account drilled into, or at the top the side (`expenses`, `income`, `funds`).
 * Drilling into an account starts it afresh; the levels above it keep theirs.
 */

export type Level = {
  /** How many categories before Other (6 unless Other's been opened). */
  size: number;
  /** Accounts left out, each with what's under it. */
  accounts: string[];
  transactions: string[];
};

/** Categories shown at first, and each tap on Other adds. */
export const PAGE = 6;

export const EMPTY: Level = { size: PAGE, accounts: [], transactions: [] };

export type Levels = ReadonlyMap<string, Level>;

const PARAM = /^breakdown\[([^\]]+)\]\[(pg|exclude)\]\[(size|accounts|transactions)\](\[\])?$/;

/** The levels a query string holds. */
export function parseLevels(search: string): Levels {
  const levels = new Map<string, Level>();
  for (const [key, value] of new URLSearchParams(search)) {
    const found = PARAM.exec(key);
    if (!found || !value) continue;
    const [, level, group, field] = found as unknown as [string, string, string, string];
    const at = levels.get(level) ?? { ...EMPTY, accounts: [], transactions: [] };
    if (group === "pg" && field === "size") {
      const size = Number(value);
      if (!Number.isInteger(size) || size < PAGE) continue;
      at.size = size;
    } else if (group === "exclude" && field === "accounts") {
      if (!at.accounts.includes(value)) at.accounts.push(value);
    } else if (group === "exclude" && field === "transactions") {
      if (!at.transactions.includes(value)) at.transactions.push(value);
    } else continue;
    levels.set(level, at);
  }
  return levels;
}

/** The levels as query parameters (`key=value`, values encoded), leaving out what's as it
 * starts. */
export function levelsQuery(levels: Levels): string[] {
  const out: string[] = [];
  for (const [level, at] of [...levels].sort(([a], [b]) => a.localeCompare(b))) {
    const name = `breakdown[${level}]`;
    if (at.size !== PAGE) out.push(`${name}[pg][size]=${at.size}`);
    for (const account of at.accounts)
      out.push(`${name}[exclude][accounts][]=${encodeURIComponent(account)}`);
    for (const id of at.transactions)
      out.push(`${name}[exclude][transactions][]=${encodeURIComponent(id)}`);
  }
  return out;
}

/** `levels` with `level` as `at` (or gone, when it's as it starts). */
export function withLevel(levels: Levels, level: string, at: Level): Levels {
  const next = new Map(levels);
  if (at.size === PAGE && !at.accounts.length && !at.transactions.length) next.delete(level);
  else next.set(level, at);
  return next;
}

/** `levels` for drilling into `account`: it and the levels under it start afresh. */
export function drilledInto(levels: Levels, account: string): Levels {
  return new Map(
    [...levels].filter(([level]) => level !== account && !level.startsWith(`${account}:`))
  );
}

/** `list` with `item` taken out if it's there, else added. */
export const toggled = (list: string[], item: string) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

/** Whether `account` is left out by `accounts`: it, or one above it. */
export const leftOut = (accounts: string[], account: string) =>
  accounts.some((left) => account === left || account.startsWith(`${left}:`));
