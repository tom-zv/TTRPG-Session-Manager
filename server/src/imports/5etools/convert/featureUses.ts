import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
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

const USES: Readonly<Record<string, FeatureUse[]>> = {
  "classFeature:second wind|fighter|xphb|1|xphb": [secondWind],
  "classFeature:second wind|fighter|phb|1|phb": [secondWind],
  "classFeature:second wind|warrior sidekick|tce|2|tce": [secondWind],
  "classFeature:bardic inspiration|bard|xphb|1|xphb": [inspiration(60, "Somebody else within 60 feet who sees or hears you. One die each.",
    "Roll the die after a failed D20 Test and add it. End this once it is rolled.")],
  "classFeature:bardic inspiration|bard|phb|1|phb": [inspiration(10, "Somebody else within 60 feet who hears you. One die each.",
    "Add the die to one check, attack roll or save before its outcome is told. End this once it is rolled.")],
  "classFeature:stunning strike|monk|xphb|5|xphb": [{
    key: "stun", name: "Stunning Strike", cost: { pool: "focus-points", amount: 1 }, note: "After a hit with a Monk weapon or an Unarmed Strike, once per turn.",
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
};

export function featureUseGrants(key: string, metadata: PcCatalogMetadata): void {
  if (Object.hasOwn(USES, key)) metadata.uses = structuredClone(USES[key]);
}

/** Every reviewed record, for the test that each still exists. */
export const FEATURE_USE_KEYS: readonly string[] = Object.keys(USES);
