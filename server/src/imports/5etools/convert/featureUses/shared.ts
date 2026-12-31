import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { UseTargets } from "shared/domain/dnd5e/useRules.js";

/** The uses of one class, its subclasses' too, by the import key of the feature that gives them. */
export type ClassUses = Readonly<Record<string, FeatureUse[]>>;

// What the uses of more than one class are made of. `spellVariants.ts` has what an effect gives, such as `defend`.

export const one: UseTargets = { who: "creatures", count: { base: 1 } };

/** The price and the timing of an ordinary Channel Divinity. */
export const channel = { timing: "action", cost: { pool: "channel-divinity", amount: 1 } } as const;
