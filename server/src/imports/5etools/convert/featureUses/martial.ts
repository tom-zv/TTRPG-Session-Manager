import type { UseAbility, UseResult, UseStep, UseTargets } from "shared/domain/dnd5e/useRules.js";

// The steps that the uses of the Barbarian, the Rogue and the Fighter are made of.

type What<R = UseResult> = R extends UseResult ? Omit<R, "on"> : never;

export const self: UseTargets = { who: "self" };
/** As many as the note says. */
export const some: UseTargets = { who: "creatures", count: null };
export const effect = { kind: "effect" } as const;

/** What happens without a test. */
export const gives = (targets: UseTargets, ...results: What[]): UseStep => ({ targets, test: null, results: results.map(result => ({ on: "always", ...result })) });
/** What a failed save brings. */
export const saves = (ability: UseAbility, targets: UseTargets, ...results: What[]): UseStep => ({ targets, test: { kind: "save", ability }, results: results.map(result => ({ on: "landed", ...result })) });
