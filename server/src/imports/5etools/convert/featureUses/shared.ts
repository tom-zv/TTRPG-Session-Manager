import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { Amount, UseTargets } from "shared/domain/dnd5e/useRules.js";
import { manual, remind } from "../effectRules.js";

/** The uses of one class, its subclasses' too, by the import key of the feature that gives them. */
export type ClassUses = Readonly<Record<string, FeatureUse[]>>;

// What the uses of more than one class are made of. `effectRules.ts` has what an effect gives, such as `defend`.

export const one: UseTargets = { who: "creatures", count: { base: 1 } };

/** As much as the level of the class that has the feature, or half of it. */
export const LEVEL: Amount = { plus: [{ of: "classLevel" }] };
export const HALF_LEVEL: Amount = { plus: [{ of: "classLevel", times: 0.5 }] };

/** Two minds that speak with each other. The next one ends it. */
export const bond = (key: string, name: string, user: string, more: Partial<NonNullable<FeatureUse["effect"]>> = {}): FeatureUse => ({
  key, name, timing: "bonus action", single: key, note: "A creature you see within 30 feet.",
  steps: [{ targets: one, test: null, results: [{ on: "always", kind: "effect" }] }],
  effect: { duration: manual, ...remind(`Speaks telepathically with the ${user}, in a language the other knows, within as many miles as the ${user}'s Charisma modifier and at least 1. Lasts as many minutes as the ${user} level.`), ...more },
});

/** The price and the timing of an ordinary Channel Divinity. */
export const channel = { timing: "action", cost: { pool: "channel-divinity", amount: 1 } } as const;

/** Where the price buys the next use itself, its counter stays empty and the form is told that it is paid. */
export const payAgain = (price: string) => `Once it is used, ${price} can pay for it again: at its counter on the sheet, then choose Already marked.`;

/** One slot of any kind, of this level or higher. */
export const anySlot = (level = 1) => ({ slot: { kind: "slot", level } }) as const;
export const pactSlot = { slot: { kind: "pact" } } as const;

/** The table resolves the roll or movement. Only the payment and turn mark go in the history. */
export const spend = (key: string, name: string, pool: string, timing: FeatureUse["timing"], note: string, amount = 1): FeatureUse =>
  ({ key, name, cost: { pool, amount }, ...(timing && { timing }), note, steps: [] });
