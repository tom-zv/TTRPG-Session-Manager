import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { UseResult, UseTargets } from "shared/domain/dnd5e/useRules.js";
import { rollBonus, change, minutes, next, remind } from "../effectRules.js";
import { channel, LEVEL, one, type ClassUses } from "./shared.js";

const area: UseTargets = { who: "creatures", count: null };
/** A price of one die. More dice are rolled and marked by hand. */
const coil = { timing: "bonus action", cost: { pool: "death-coil", amount: 1 } } as const;
const MORE = "Somebody you see within 60 feet. At least one die, up to your Charisma modifier: roll them together and mark those beyond the first on the sheet.";

/** What Runeforging does to this damage. The table enters the final amount. */
const ignores = (rune: "Frost" | "Unholy", type: "Cold" | "Necrotic") => ` While you wield the weapon with the ${rune} rune, ignore Resistance to ${type}.`;

/** The improved one adds to both, whatever the save. */
const deathCoil = (improved: boolean, suffix = improved ? "-14" : ""): FeatureUse[] => [
  { key: `coil${suffix}`, name: "Death Coil: harm", ...coil, ...(improved && { replaces: "coil" }), note: `${MORE}${ignores("Unholy", "Necrotic")}`,
    steps: [{ targets: one, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "damage", damageTypes: ["necrotic"], amount: { dice: { base: 1, sides: 8 } }, half: true },
      ...improved ? [{ on: "always", kind: "damage", damageTypes: ["necrotic"], amount: { plus: [{ of: "cha" }], atLeast: 1 } } satisfies UseResult] : []] }] },
  { key: `coil-heal${suffix}`, name: "Death Coil: heal an Undead", ...coil, ...(improved && { replaces: "coil-heal" }), note: MORE,
    steps: [{ targets: { who: "creatures", count: { base: 1 }, creatureTypes: ["undead"] }, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 1, sides: 8 }, ...improved && LEVEL } }] }] },
];

/** Paid by Channel Divinity, right after the Rune Strike spell. */
const { cost } = channel;
const RUNE = "After Rune Strike.";

export const deathKnight: ClassUses = {
  "classFeature:death coil|death knight|wow|1|wow": deathCoil(false),
  "classFeature:improved death coil|death knight|wow|14|wow": deathCoil(true),

  // The rune on the weapon decides which of these it can be. From level 20 any.
  "subclassFeature:runeforging|death knight|wow|ebon blade|wow|3|wow": [{ key: "blood-rune", name: "Blood Rune",
    note: "When you reduce an enemy to 0 HP with the inscribed weapon in hand.",
    steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "tempHp", amount: { plus: [{ of: "cha" }, { of: "classLevel" }] } }] }] }],
  "subclassFeature:runic power|death knight|wow|ebon blade|wow|3|wow": [
    { key: "power-blood", name: "Runic Power: Blood", cost, note: `${RUNE} As much as its Necrotic damage.`,
      steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: "byHand" }] }] },
    { key: "power-frost", name: "Runic Power: Frost", cost, note: `${RUNE} Its target, and each enemy within 10 feet of it.${ignores("Frost", "Cold")}`,
      steps: [{ targets: area, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["cold"], amount: { dice: { base: 2, sides: 6 } } }] }] },
    { key: "power-unholy", name: "Runic Power: Unholy", cost, note: `${RUNE} Its target.`,
      steps: [{ targets: one, test: null, results: [{ on: "always", kind: "effect" }] }],
      effect: { duration: next("source", "end"), ...change(rollBonus("save", "-1d6", { when: "on the next save" })), ...remind("End after the next save.") } },
  ],
  // The Blood rune's part is a Reaction on the sheet, and the Unholy one changes a spell.
  "subclassFeature:runic mastery|death knight|wow|ebon blade|wow|15|wow": [{ key: "mastery-frost", name: "Runic Mastery: Frost", cost: { pool: "runic-mastery", amount: 1 },
    note: `In place of one attack of the Attack action: a 30-foot Cone.${ignores("Frost", "Cold")}`,
    steps: [{ targets: area, test: { kind: "save", ability: "dex" }, results: [{ on: "landed", kind: "damage", damageTypes: ["cold"], amount: { dice: { base: 8, sides: 6 } }, half: true }] }] }],
  "subclassFeature:aspect of the horsemen|death knight|wow|ebon blade|wow|20|wow": [{ key: "horsemen", name: "Aspect of the Horsemen", timing: "bonus action",
    cost: { pool: "aspect-of-the-horsemen", amount: 1 }, note: "A level 5 spell slot gives a spent use back: mark both on the sheet.", steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: minutes(10), ...remind("Runic Power and Runic Mastery can have any rune's effect. A level 4 spell slot gives a use of Runic Mastery back.") } }],
};
