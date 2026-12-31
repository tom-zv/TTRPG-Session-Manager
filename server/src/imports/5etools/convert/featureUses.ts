import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { UseTargets } from "shared/domain/dnd5e/useRules.js";

/**
 * What the books let a feature's holder do, reviewed per record, in the format every use has. The dice, DCs and attack
 * bonuses are those of `featureValues.ts`, and the counter in `cost` is one of `resourceGrants.ts`. Notes and reminders are
 * our own short words for what the steps cannot say.
 */

const one: UseTargets = { who: "creatures", count: { base: 1 } };

const secondWind: FeatureUse = {
  key: "second-wind", name: "Second Wind", timing: "bonus action", cost: { pool: "second-wind", amount: 1 },
  steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }],
};

const inspiration = (minutes: number, note: string, reminder: string): FeatureUse => ({
  key: "inspire", name: "Bardic Inspiration", timing: "bonus action", cost: { pool: "bardic-inspiration", amount: 1 }, note,
  steps: [{ targets: one, test: null, results: [{ on: "always", kind: "effect" }] }],
  effect: { duration: { kind: "minutes", count: minutes, anchor: "source", boundary: "start" }, shows: "printed",
    reminders: [{ context: "active", text: reminder }] },
});

/** One point for each Hit Point and five for each condition, in one use. */
const layOnHands = (key: string, timing: "action" | "bonus action", conditions: StandardCondition[], more: Pick<FeatureUse, "note" | "replaces"> = {}): FeatureUse => ({
  key, name: "Lay on Hands", timing, cost: { pool: "lay-on-hands", per: { hp: 1, condition: 5 } }, ...more,
  steps: [{ targets: one, test: null, results: [{ on: "always", kind: "heal", amount: "byHand" }, { on: "always", kind: "end", conditions }] }],
});

const channel = { timing: "action", cost: { pool: "channel-divinity", amount: 1 } } as const;
const undead: UseTargets = { who: "creatures", count: null, creatureTypes: ["undead"] };

const actionSurge = (note: string): FeatureUse => ({
  key: "action-surge", name: "Action Surge", cost: { pool: "action-surge", amount: 1 }, note,
  steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "extraAction" }] }],
});

const USES: Readonly<Record<string, FeatureUse[]>> = {
  "classFeature:second wind|fighter|xphb|1|xphb": [secondWind],
  "classFeature:second wind|fighter|phb|1|phb": [secondWind],
  "classFeature:second wind|warrior sidekick|tce|2|tce": [secondWind],
  "classFeature:action surge|fighter|xphb|2|xphb": [actionSurge("On your turn, and once a turn. Not for the Magic action.")],
  "classFeature:action surge|fighter|phb|2|phb": [actionSurge("On your turn, and once a turn.")],
  "classFeature:bardic inspiration|bard|xphb|1|xphb": [inspiration(60, "Somebody else within 60 feet who sees or hears you. One die each.",
    "Roll the die after a failed D20 Test and add it. End this once it is rolled.")],
  "classFeature:bardic inspiration|bard|phb|1|phb": [inspiration(10, "Somebody else within 60 feet who hears you. One die each.",
    "Add the die to one check, attack roll or save before its outcome is told. End this once it is rolled.")],
  "classFeature:stunning strike|monk|xphb|5|xphb": [{
    key: "stun", name: "Stunning Strike", cost: { pool: "focus-points", amount: 1 }, limit: "turn", note: "After a hit with a Monk weapon or an Unarmed Strike.",
    steps: [{ targets: one, test: { kind: "save", ability: "con" }, results: [
      { on: "landed", kind: "effect", variant: "stunned" }, { on: "resisted", kind: "effect", variant: "slowed" }] }],
    effect: { duration: { kind: "nextTurn", anchor: "source", boundary: "start" }, variants: [
      { key: "stunned", name: "Stunned", rules: { conditions: [{ name: "stunned" }] } },
      { key: "slowed", name: "Slowed", rules: { reminders: [{ context: "active", text: "Half Speed. The next attack roll against it has Advantage." }] } }] },
  }],
  // The older one does nothing on a success and lasts through the Monk's next turn.
  "classFeature:stunning strike|monk|phb|5|phb": [{
    key: "stun", name: "Stunning Strike", cost: { pool: "ki-points", amount: 1 }, note: "After a hit with a melee weapon attack.",
    steps: [{ targets: one, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "nextTurn", anchor: "source", boundary: "end" }, conditions: [{ name: "stunned" }] },
  }],
  "classFeature:lay on hands|paladin|xphb|1|xphb": [layOnHands("touch", "bonus action", ["poisoned"])],
  "classFeature:restoring touch|paladin|xphb|14|xphb": [layOnHands("touch-14", "bonus action",
    ["poisoned", "blinded", "charmed", "deafened", "frightened", "paralyzed", "stunned"], { replaces: "touch" })],
  "classFeature:lay on hands|paladin|phb|1|phb": [layOnHands("touch", "action", ["poisoned"],
    { note: "Hit Points or cures, not both. Nothing for Undead and Constructs. Each poison costs 5: for a second one, a disease, or a poison without the condition, take 5 more on the sheet." })],
  "classFeature:divine spark|cleric|xphb|2|xphb": [
    { key: "spark-heal", name: "Divine Spark: heal", ...channel, note: "Somebody else within 30 feet whom you see.",
      steps: [{ targets: one, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }] },
    { key: "spark-harm", name: "Divine Spark: harm", ...channel, note: "Somebody else within 30 feet whom you see.",
      steps: [{ targets: one, test: { kind: "save", ability: "con" }, results: [
        { on: "landed", kind: "damage", damageTypes: ["necrotic", "radiant"], amount: { printed: true }, half: true }] }] },
  ],
  "classFeature:turn undead|cleric|xphb|2|xphb": [{
    key: "turn", name: "Turn Undead", ...channel, note: "Those you choose within 30 feet.",
    steps: [{ targets: undead, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "minutes", count: 1, anchor: "source", boundary: "start" }, conditions: [{ name: "frightened" }, { name: "incapacitated" }],
      endsWhen: ["sourceIncapacitated", "sourceDead"], reminders: [
        { context: "active", text: "Moves as far from the Cleric as it can on its turns." },
        { context: "damage", text: "Any later damage ends this on it. Sear Undead does not." }] },
  }],
  "classFeature:sear undead|cleric|xphb|5|xphb": [{
    key: "sear", name: "Sear Undead", with: "turn",
    steps: [{ targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["radiant"], amount: { printed: true } }] }],
  }],
  // The older one imposes no condition. What Destroy Undead kills depends on the Challenge Rating, which stays with the table.
  "classFeature:channel divinity: turn undead|cleric|phb|2|phb": [{
    key: "turn", name: "Turn Undead", ...channel, note: "Every Undead within 30 feet that sees or hears you.",
    steps: [{ targets: undead, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "minutes", count: 1, anchor: "source", boundary: "start" }, reminders: [
      { context: "active", text: "Flees and stays more than 30 feet away. No Reactions. Its action is Dash, breaking free, or Dodge where it cannot flee." },
      { context: "damage", text: "Any damage ends this on it." }] },
  }],
};

export function featureUseGrants(key: string, metadata: PcCatalogMetadata): void {
  if (Object.hasOwn(USES, key)) metadata.uses = structuredClone(USES[key]);
}

/** Every reviewed record, for the test that each still exists. */
export const FEATURE_USE_KEYS: readonly string[] = Object.keys(USES);
