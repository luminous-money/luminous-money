/**
 * Categorization rules: the user's own "if this, then that", per book. Every condition is
 * optional, but a rule needs at least one; a transaction matches when all of its conditions
 * hold. The most specific matching rule wins (more conditions); a tie goes to the newest.
 */

export type RuleConditions = {
  /** The account imported into. */
  account: string | null;
  /** The payee (as the bank gave it) is this, ignoring case; with `payee_regex`, matches it. */
  payee: string | null;
  /** The description contains this text (ignoring case); with `contains_regex`, matches it. */
  contains: string | null;
  /** `payee` is a regular expression, found anywhere in the payee (anchor it for the whole). */
  payee_regex?: boolean;
  /** `contains` is a regular expression, found anywhere in the description (ignoring case). */
  contains_regex?: boolean;
  /** The amount (signed: negative is money out) is at least / at most this. */
  min: string | null;
  max: string | null;
};

export type CategoryRule = {
  id: string;
  book_id: string;
  name: string;
  conditions: RuleConditions;
  /** The category: the account on the other side. */
  account: string;
  /** A clean payee to give, if any. */
  payee: string | null;
  /** Stage matching transactions confirmed, skipping review. */
  auto_confirm: boolean;
  /** A fund named on their category's split: what pays for it (spending), or what gets it
   * (money in, a transfer's receiving side). */
  fund: string | null;
  /** How many transactions it has categorized. */
  applied: number;
  created_at: string;
  updated_at: string;
};

export type CategoryRuleIn = Pick<
  CategoryRule,
  "name" | "conditions" | "account" | "payee" | "auto_confirm"
> & { fund?: string | null };

export type CategoryRulePatch = Partial<CategoryRuleIn> & { updated_at: string };

/** How many conditions a rule sets: its specificity (the regex marks are how, not more). */
export function specificity(c: RuleConditions): number {
  return [c.account, c.payee, c.contains, c.min, c.max].filter((v) => v != null && v !== "").length;
}

/**
 * A rule's text condition against `text` (Kael, 2026-12-21): plain, it's literal, nothing in it
 * special (`whole`: all of `text`, else anywhere in it), ignoring case; as a regular expression,
 * it's JavaScript's, as typed (`\s`, `\t`, `\.` mean what they do in one), found anywhere in
 * `text` unless anchored, ignoring case. One that won't compile matches nothing.
 */
export function textMatches(
  text: string,
  pattern: string,
  regex: boolean | undefined,
  whole: boolean
): boolean {
  if (regex) {
    try {
      return new RegExp(pattern, "i").test(text);
    } catch {
      return false;
    }
  }
  const [t, p] = [text.toLowerCase(), pattern.toLowerCase()];
  return whole ? t === p : t.includes(p);
}

/** Why a rule's regular expressions won't do, or null. */
export function patternProblem(c: RuleConditions): string | null {
  for (const [pattern, regex] of [
    [c.payee, c.payee_regex],
    [c.contains, c.contains_regex],
  ] as const) {
    if (!regex || !pattern) continue;
    try {
      new RegExp(pattern, "i");
    } catch (e) {
      return `${pattern} isn't a regular expression: ${e instanceof Error ? e.message : e}`;
    }
  }
  return null;
}

/**
 * A description pattern for a payee key (payees.ts: the description made plain), as rules
 * matched by before they matched the payee and description (Kael, 2026-12-21): its words in
 * order, as whole words, anything between (what the key dropped: "POS", "#42", the state). So
 * `costco gas` is `\bcostco\b.*\bgas\b`. Looser than the key was (more may follow), never
 * missing what it caught.
 */
export function keyPattern(key: string): string {
  return key
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => `\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`)
    .join(".*");
}
