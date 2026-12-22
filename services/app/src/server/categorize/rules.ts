/**
 * The `rules` categorizer: the user's own rules (src/shared/rules.ts). A matching rule proposes
 * its category and payee with full confidence, so a bank row is settled (a receipt with several
 * splits takes it as the fallback), and it may confirm the transaction automatically: the only
 * way anything skips review.
 */
import type { IncomingTransaction } from "../../shared/categorizer-api.js";
import { add, isNegative, negate } from "../../shared/decimal.js";
import {
  patternProblem,
  specificity,
  textMatches,
  type CategoryRule,
  type CategoryRuleIn,
} from "../../shared/rules.js";
import type { Account } from "@luminous-money/ledger-client";
import type { Categorizer, Request } from "./types.js";

/** a ≤ b, for decimal strings. */
const atMost = (a: string, b: string) => !isNegative(add(b, negate(a)));

export function matches(rule: CategoryRule, t: IncomingTransaction): boolean {
  const c = rule.conditions;
  if (specificity(c) === 0) return false;
  if (c.account && c.account !== t.account) return false;
  if (c.payee && !textMatches(t.payee ?? "", c.payee, c.payee_regex, true)) return false;
  if (c.contains && !textMatches(t.description, c.contains, c.contains_regex, false)) return false;
  if (c.min && !atMost(c.min, t.amount.number)) return false;
  if (c.max && !atMost(t.amount.number, c.max)) return false;
  return true;
}

/** The rule that applies to `t`, if any: the most specific match, the newest on a tie. */
export function ruleFor(rules: CategoryRule[], t: IncomingTransaction): CategoryRule | undefined {
  return rules
    .filter((r) => matches(r, t))
    .sort(
      (a, b) =>
        specificity(b.conditions) - specificity(a.conditions) ||
        b.created_at.localeCompare(a.created_at)
    )[0];
}

export function rules(load: (book: string) => CategoryRule[]): Categorizer {
  return {
    name: "rules",
    async categorize(request: Request) {
      const all = load(request.book.id);
      return {
        proposals: request.transactions.flatMap((t) => {
          const rule = ruleFor(all, t);
          if (!rule) return [];
          return [
            {
              id: t.id,
              postings: [{ account: rule.account }],
              ...(rule.payee ? { payee: rule.payee } : {}),
              confidence: 1,
              reason: `Rule "${rule.name}"`,
              auto_confirm: rule.auto_confirm,
              rule_id: rule.id,
              ...(rule.fund ? { fund: rule.fund } : {}),
            },
          ];
        }),
      };
    },
  };
}

const DECIMAL = /^-?\d+(\.\d+)?$/;

/** Why a rule can't be saved, or null if it can. With `funds` (the book's active funds), its
 * fund must be one of them. */
export function ruleProblem(
  rule: CategoryRuleIn | null,
  accounts: Account[],
  funds?: string[]
): string | null {
  if (!rule?.name?.trim()) return "Name the rule";
  const c = rule.conditions;
  if (!c || specificity(c) === 0) return "Give the rule at least one condition";
  for (const mark of [c.payee_regex, c.contains_regex])
    if (mark !== undefined && typeof mark !== "boolean") return "A regex mark is true or false";
  const pattern = patternProblem(c);
  if (pattern) return pattern;
  for (const bound of [c.min, c.max])
    if (bound && !DECIMAL.test(bound)) return "Amounts are numbers, like -25.00";
  const leaves = new Set(
    accounts.filter((a) => a.kind === "leaf" && !a.implicit && !a.close).map((a) => a.name)
  );
  if (!leaves.has(rule.account)) return `${rule.account || "The category"} isn't an open account`;
  if (c.account && !leaves.has(c.account)) return `${c.account} isn't an open account`;
  if (rule.fund && funds && !funds.includes(rule.fund)) return `${rule.fund} isn't an active fund`;
  return null;
}
