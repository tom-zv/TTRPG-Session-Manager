import { change, defend, extra, manual, maximum, minutes, remind } from "../effectRules.js";
import { DAMAGE_TYPE_NAMES } from "shared/domain/dnd5e/statChange.js";
import { always, creatures, damage, dice, effect, halved, heal, on, only, save, tempHp, affected } from "../spellRule.js";
import { asSpell, bonusAction, day, drunk, hour, lasts, part, plus, target, use, usesOne, type ItemUses } from "./shared.js";

const healing = (count: number, flat: number) => [use("Drink", { ...bonusAction, ...usesOne, steps: [always(target, heal(plus(count, 4, flat)))] })];
const resistance = (type: string) => [`named:potion of ${type} resistance|xdmg`, [use("Drink", drunk({ duration: hour, ...defend({ resist: [type] }) }))]] as const;
const strength = (giant: string, score: number) => [`named:potion of ${giant} giant strength|xdmg`,
  [use("Drink", drunk(lasts(hour, `Strength ${score} if higher than its own. Restore it when this ends.`)))]] as const;

/** Potions, and the oils and perfumes that come in the same vials. */
export const potions: ItemUses = {
  "named:potion of healing|xdmg": healing(2, 2),
  "named:potion of greater healing|xdmg": healing(4, 4),
  "named:potion of superior healing|xdmg": healing(8, 8),
  "named:potion of supreme healing|xdmg": healing(10, 20),
  ...Object.fromEntries(["acid", "cold", "fire", "force", "lightning", "necrotic", "poison", "psychic", "radiant", "thunder"].map(resistance)),
  ...Object.fromEntries([strength("hill", 21), strength("frost", 23), strength("stone", 23), strength("fire", 25), strength("cloud", 27), strength("storm", 29)]),
  "named:elixir of health|xdmg": [use("Drink", { ...bonusAction, ...usesOne, note: "Also cures magical contagions.",
    steps: [always(target, { on: "always", kind: "end", conditions: ["blinded", "deafened", "paralyzed", "poisoned"] })] })],
  "named:potion of animal friendship|xdmg": [use("Drink", { ...bonusAction, ...usesOne, dc: 13, note: "The drinker casts Animal Friendship at level 3.",
    steps: [save(only(creatures(3), "beast"), "wis", effect("landed"))], effect: asSpell("Animal Friendship", {}) })],
  "named:potion of clairvoyance|xdmg": [use("Drink", drunk({ ...lasts(minutes(10), "Choose where the sensor is and whether it sees or hears.") }))],
  "named:potion of climbing|xdmg": [use("Drink", drunk(lasts(hour, "Climb Speed equal to its Speed, and Advantage on Strength (Athletics) checks to climb.")))],
  "named:potion of comprehension|xdmg": [use("Drink", drunk(asSpell("Comprehend Languages", { duration: hour, ...remind("Understands every language it hears or reads.") })))],
  "named:potion of diminution|xdmg": [use("Drink", { ...drunk(asSpell("Enlarge/Reduce", { duration: manual }, "reduce")), note: "Roll 1d4 for the hours it lasts." })],
  "named:potion of growth|xdmg": [use("Drink", drunk(asSpell("Enlarge/Reduce", { duration: minutes(10) }, "enlarge")))],
  "named:potion of fire breath|xdmg": [use("Drink", { ...drunk(lasts(hour, "Breathe fire as a Bonus Action at a target within 30 feet. End this after three breaths.")), dc: 13,
    steps: [always(target, effect("always")), on(["bonusAction"], save(target, "dex", halved(dice(4, 6), "fire")))] })],
  "named:potion of flying|xdmg": [use("Drink", drunk({ ...lasts(hour, "Fly Speed equal to its Speed, with hover."), afterwards: "Whoever is still in the air falls, unless something else holds them aloft." }))],
  "named:potion of gaseous form|xdmg": [use("Drink", drunk(asSpell("Gaseous Form", {
    ...remind("Only movement is a 10-foot hovering Fly Speed. Can't talk, handle objects, attack or cast. Advantage on Strength, Dexterity and Constitution saves. Ends at 0 HP or by its Bonus Action.") })))],
  "named:potion of greater invisibility|xdmg": [use("Drink", drunk({ ...lasts(hour, "Stays through attacks and spells."), conditions: [{ name: "invisible" }] }))],
  "named:potion of invisibility|xdmg": [use("Drink", drunk({ ...lasts(hour, "Ends when it makes an attack roll, deals damage or casts a spell."), conditions: [{ name: "invisible" }] }))],
  "named:potion of heroism|xdmg": [use("Drink", drunk({ ...asSpell("Bless", { duration: hour }), losesTempHp: true }, tempHp({ flat: { base: 10 } })))],
  "named:potion of invulnerability|xdmg": [use("Drink", drunk({ duration: minutes(1), ...defend({ resist: DAMAGE_TYPE_NAMES }) }))],
  "named:potion of mind reading|xdmg": [use("Drink", { ...drunk(asSpell("Detect Thoughts", { duration: minutes(10),
    ...remind("Senses thinking creatures within 30 feet or reads one's thoughts, by a Magic action. Probing deeper forces a DC 13 Wisdom save.") })) })],
  "named:potion of poison|xdmg": [use("Drink", { ...bonusAction, ...usesOne, dc: 13,
    steps: [save(target, "con", damage("always", dice(4, 6), "poison"), effect("landed"))], effect: { duration: hour, conditions: [{ name: "poisoned" }] } })],
  "named:potion of pugilism|xdmg": [use("Drink", drunk({ duration: minutes(10), ...change(extra("1d6", "force", { with: ["unarmed"] })) }))],
  "named:potion of speed|xdmg": [use("Drink", drunk(asSpell("Haste", {
    ...remind("Speed doubled, Advantage on Dexterity saves and an extra action each turn: one attack only, Dash, Disengage, Hide or Utilize. No lethargy when it ends.") })))],
  "named:potion of vitality|xdmg": [use("Drink", { ...drunk(lasts(day, "Hit Point Dice spent restore their highest number."), { on: "always", kind: "end", conditions: ["poisoned"] }), note: "Removes every Exhaustion level too." })],
  "named:potion of water breathing|xdmg": [use("Drink", drunk(lasts(day, "Breathes underwater.")))],
  "named:philter of love|xdmg": [use("Drink", { ...drunk({ ...lasts(minutes(10), "Charmed by the first creature it sees."),
    variants: [part("Charmed", { duration: hour, conditions: [{ name: "charmed" }], ...remind("Charmed by the creature it saw first.") })] }),
  steps: [always(target, effect("always")), on(["trigger"], always(affected, { on: "always", kind: "end" }, effect("always", "charmed")))] })],
  "named:oil of etherealness|xdmg": [use("Coat a creature", { ...usesOne, note: "Takes 10 minutes. Medium or smaller, with one more vial for each larger size.",
    steps: [always(target, effect("always"))], effect: asSpell("Etherealness", { duration: hour, ...remind("On the Ethereal Plane.") }) })],
  "named:oil of slipperiness|xdmg": [
    use("Coat a creature", { ...usesOne, note: "Takes 10 minutes. Medium or smaller, with one more vial for each larger size.",
      steps: [always(target, effect("always"))], effect: asSpell("Freedom of Movement", { duration: minutes(480) }) }),
    use("Pour it out", { timing: "action", ...usesOne, steps: [always({ who: "self" }, effect("always"))],
      effect: lasts(minutes(480), "A 10-foot square as if by Grease: Difficult Terrain, and a Dexterity save or Prone on entering it or ending a turn there.") }),
  ],
  "named:flask of the titans|wow": [use("Drink", drunk({ duration: hour, ...change(maximum(30)) }))],
  "named:perfume of bewitching|xdmg": [use("Apply", { timing: "action", ...usesOne, steps: [always({ who: "self" }, effect("always"))],
    effect: lasts(hour, "Advantage on Deception and Persuasion checks to influence a creature within 5 feet of you.") })],
};
