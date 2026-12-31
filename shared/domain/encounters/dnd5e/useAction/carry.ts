import type { UseAnswers } from "../../../../DTO/actionProposals.js";
import { sameJson } from "../../../sameJson.js";

/** Rows are told apart by their place among those of one creature in one step. */
function keyed<T>(rows: readonly T[], keyOf: (row: T) => string) {
  const seen = new Map<string, number>();
  return new Map(rows.map(row => {
    const key = keyOf(row);
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    return [`${key}:${count}`, row] as const;
  }));
}

/** What the player changed since is theirs. Everything else stays as the GM answered it, also what the GM added or took out. */
function merge<T>(before: readonly T[], review: readonly T[], next: readonly T[], keyOf: (row: T) => string): T[] {
  const [old, kept, sent] = [before, review, next].map(rows => keyed(rows, keyOf));
  const rows = [...sent].flatMap(([key, row]) => {
    if (!old.has(key) || !sameJson(old.get(key), row)) return [row];
    return kept.has(key) ? [kept.get(key)!] : [];
  });
  return [...rows, ...[...kept].flatMap(([key, row]) => old.has(key) || sent.has(key) ? [] : [row])];
}

/** The GM's private answers for a request that comes back corrected. */
export function carryReview(before: UseAnswers, review: UseAnswers, next: UseAnswers): UseAnswers {
  return {
    rows: merge(before.rows, review.rows, next.rows, ({ step, target }) => `${step}:${target.instanceId}`).sort((a, b) => a.step - b.step),
    totals: merge(before.totals, review.totals, next.totals, ({ step, result }) => `${step}:${result}`),
    effect: sameJson(before.effect, next.effect) ? review.effect : next.effect,
    added: merge(before.added, review.added, next.added, ({ kind, target }) => `${kind}:${target.instanceId}`),
  };
}
