import { manual, minutes, remind, repeat, change, scaleSpeed } from "../effectRules.js";
import type { LastingEffect, UseResult } from "shared/domain/dnd5e/useRules.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { EffectDuration } from "shared/DTO/effects/types.js";
import { affected, always, damage, dice, effect, halved, on, save } from "../spellRule.js";
import { day, forced, hour, lasts, part, target, use, usesOne, type ItemUses } from "./shared.js";

/** `conditions` last while the creature is Poisoned by it. */
const poisoned = (duration: EffectDuration, text?: string, ...conditions: StandardCondition[]): LastingEffect =>
  ({ duration, conditions: [{ name: "poisoned" }, ...conditions.map(name => ({ name, dependsOn: "poisoned" as const }))], ...text && remind(text) });
const poison = (dc: number, left: LastingEffect, ...more: UseResult[]) => [use("Poison", { ...usesOne, dc, ...forced(target, "con", left, ...more) })];
const venom = (dc: number, count: number) => [use("Poison", { ...usesOne, dc, steps: [save(target, "con", halved(dice(count, 6), "poison"))] })];
const WAKES = "Wakes when it takes damage or another creature takes an action to shake it, and stays Poisoned.";

/** Poisons, pressed when the creature is subjected to one. */
export const poisons: ItemUses = {
  "named:assassin's blood|xdmg": poison(10, poisoned(day), halved(dice(1, 12), "poison")),
  "named:burnt othur fumes|xdmg": [use("Poison", { ...usesOne, dc: 13, steps: [
    save(target, "con", damage("landed", dice(3, 6), "poison"), effect("landed")),
    on(["targetTurnStart"], save(affected, "con", damage("landed", dice(1, 6), "poison"))),
  ], effect: lasts(manual, "Saves at the start of each of its turns. Count the successes: after three the poison ends.") })],
  "named:carrion crawler mucus|xdmg": poison(13, { ...poisoned(minutes(1), undefined, "paralyzed"), ...repeat("con") }),
  "named:essence of ether|xdmg": poison(15, poisoned(minutes(480), WAKES, "unconscious")),
  "named:lolth's sting|xdmg": [use("Poison", { ...usesOne, dc: 13, note: "Failing by 5 or more leaves the deep sleep.", steps: [save(target, "con", effect("landed"))],
    effect: { ...poisoned(hour), variants: [part("Deep sleep", poisoned(hour, WAKES, "unconscious"))] } })],
  "named:malice|xdmg": poison(15, poisoned(hour, undefined, "blinded")),
  "named:midnight tears|xdmg": [use("Poison", { ...usesOne, dc: 17, note: "Does nothing until midnight.", steps: [
    always(target, effect("always")), on(["trigger"], save(affected, "con", halved(dice(9, 6), "poison"), { on: "always", kind: "end" })),
  ], effect: lasts(manual, "Saves at midnight, and the poison is spent. Anything that ends the Poisoned condition before then neutralizes it.") })],
  "named:oil of taggit|xdmg": poison(13, poisoned(day, "Wakes when it takes damage, and stays Poisoned.", "unconscious")),
  "named:pale tincture|xdmg": [use("Poison", { ...usesOne, dc: 16, steps: [
    save(target, "con", damage("landed", dice(1, 6), "poison"), effect("landed")),
    on(["trigger"], save(affected, "con", damage("landed", dice(1, 6), "poison"))),
  ], effect: poisoned(manual, "Saves every 24 hours, and after seven successes the poison ends. Its damage can't be healed before then.") })],
  "named:purple worm poison|xdmg": venom(21, 10),
  "named:serpent venom|xdmg": venom(11, 3),
  "named:torpor|xdmg": [{ ...poison(15, { ...poisoned(manual), ...change(scaleSpeed(0.5)) })[0], note: "Roll 4d6 for the hours it lasts." }],
  "named:truth serum|xdmg": poison(11, poisoned(hour, "Can't knowingly tell a lie.")),
  "named:wyvern poison|xdmg": venom(14, 7),
};
