import type { EffectDuration } from "shared/DTO/effects/types.js";
import type { ItemUse } from "shared/domain/dnd5e/itemUse.js";
import type { Amount, LastingEffect, LastingRules, UseAbility, UseResult, UseTargets } from "shared/domain/dnd5e/useRules.js";
import { manual, minutes, remind } from "../../encounterEffects/spellVariants.js";
import { always, creatures, dice, effect, held, save } from "../spellRule.js";
import { effectOf, SPELL_RULES, variantKey } from "../spellRules.js";

/** The uses of some items by import key. A family's are those of every item made from it. */
export type ItemUses = Readonly<Record<string, ItemUse[]>>;

// The words that item uses are written in, beside those of `spellRule.ts` and `spellVariants.ts`.

/** The key of a use comes from its name. */
export const use = (name: string, rest: Omit<ItemUse, "key" | "name">): ItemUse => ({ key: variantKey(name), name, ...rest });
export const action = { timing: "action" } as const;
export const bonusAction = { timing: "bonus action" } as const;
export const usesOne = { cost: { one: true } } as const;
export const charges = (count: number) => ({ cost: { charges: count } });

export const target = creatures(1);
export const plus = (base: number, sides: number, flat: number): Amount => ({ ...dice(base, sides), flat: { base: flat } });

export const lasts = (duration: EffectDuration, text: string): LastingRules & { duration: EffectDuration } => ({ duration, ...remind(text) });
export const part = (name: string, rules: LastingRules) => ({ key: variantKey(name), name, rules });

/** Something on the user that runs until its text says so, or for some time. */
export const runs = (duration: EffectDuration, text: string): Pick<ItemUse, "steps" | "effect"> => ({ steps: [held], effect: lasts(duration, text) });
/** An effect for whoever fails a save against the item's DC. */
export const forced = (targets: UseTargets, ability: UseAbility, lasting: LastingEffect, ...more: UseResult[]): Pick<ItemUse, "steps" | "effect"> =>
  ({ steps: [save(targets, ability, ...more, effect("landed"))], effect: lasting });

/** What a spell leaves, for an item that gives its effect without a casting. The rest is the item's own. */
export function asSpell(name: string, own: Partial<LastingEffect>, variant?: string): LastingEffect {
  const { variants, ...whole } = effectOf(SPELL_RULES[name])!;
  return { ...whole, ...variants?.find(({ key }) => key === variant)?.rules, ...own };
}

/** A potion for the one who drinks it, or for somebody who is given it. */
export const drunk = (effectLeft: LastingEffect, ...more: UseResult[]): Omit<ItemUse, "key" | "name"> =>
  ({ ...bonusAction, ...usesOne, steps: [always(target, ...more, effect("always"))], effect: effectLeft });

/** A creature that comes with the item, tracked on whoever called it. */
export const summons = (duration: EffectDuration, text = "Acts right after you and obeys you. Take it off the board when it dies or you dismiss it."): Omit<ItemUse, "key" | "name"> =>
  ({ ...action, ...runs(duration, text) });

export const hour = minutes(60), day = minutes(1440), untilStopped = manual;
export const dawn = "Once until the next dawn.";
