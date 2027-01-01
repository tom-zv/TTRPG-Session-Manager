import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { UseStep, UseTargets } from "shared/domain/dnd5e/useRules.js";
import { minutes, next, remind } from "../effectRules.js";
import { LEVEL, one, spend, type ClassUses } from "./shared.js";

/** As many as the note says. */
const some: UseTargets = { who: "creatures", count: null };
const blast = (damageType: string, amount: { dice: { base: number; sides: number } } | { printed: true }): UseStep =>
  ({ targets: some, test: { kind: "save", ability: "dex" }, results: [{ on: "landed", kind: "damage", damageTypes: [damageType], amount, half: true }] });

// ── Armorer ──
const field = (more: Pick<FeatureUse, "cost" | "note">): FeatureUse => ({
  key: "field", name: "Defensive Field", timing: "bonus action", ...more,
  steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "tempHp", amount: LEVEL }] }],
});
/** What a hit with an armor's own weapon leaves. The attack itself is on the sheet. */
const mark = (key: string, name: string, note: string, text: string): FeatureUse => ({
  key, name, note, steps: [{ targets: one, test: null, results: [{ on: "always", kind: "effect" }] }],
  effect: { duration: next("source", "start"), ...remind(text) },
});
const PULSE = "Disadvantage on attack rolls against anybody but the Artificer.";

// ── Artillerist ──
/** A 2014 cannon is made as one of the three and does only that. No screen of the sheet holds it, so the uses say so. */
const MADE = "Only a cannon made as this one, on your turn and within 60 feet of you. ";
/** What the cannon does to others. The sheet holds the cannon itself. Explosive Cannon gives both attacks one more die. */
const cannonAttacks = (explosive: boolean, made = ""): FeatureUse[] => {
  const amount = { dice: { base: explosive ? 3 : 2, sides: 8 } };
  const version = (key: string) => explosive ? { key: `${key}-9`, replaces: key } : { key };
  return [
    { ...version("flames"), name: "Eldritch Cannon: Flamethrower", timing: "bonus action",
      note: made + "Everybody in a 15-foot cone from the cannon. Lights flammable objects that nobody wears or carries.", steps: [blast("fire", amount)] },
    { ...version("ballista"), name: "Eldritch Cannon: Force Ballista", timing: "bonus action",
      note: made + "Within 120 feet of the cannon. A creature that is hit is also pushed up to 5 feet away from it.",
      steps: [{ targets: one, test: { kind: "attack", reach: "ranged" }, results: [{ on: "landed", kind: "damage", damageTypes: ["force"], amount }] }] },
  ];
};
const protector = (made = ""): FeatureUse => ({
  key: "protector", name: "Eldritch Cannon: Protector", timing: "bonus action", note: made + "Those you choose within 10 feet of the cannon. The cannon gets them too: keep count of its own by hand.",
  steps: [{ targets: some, test: null, results: [{ on: "always", kind: "tempHp", amount: { printed: true } }] }],
});
const detonate = (sides: number, note: string, more: Pick<FeatureUse, "timing"> = {}): FeatureUse => ({
  key: "detonate", name: "Eldritch Cannon: Detonate", ...more, note: `Everybody within 20 feet of the cannon. ${note}`, steps: [blast("force", { dice: { base: 3, sides } })],
});

// ── Battle Smith ──
/** One use, as its once a turn and its counter hold for both. */
const JOLT: FeatureUse = {
  key: "jolt", name: "Arcane Jolt", cost: { pool: "arcane-jolt", amount: 1 }, limit: "turn",
  note: "After a hit with your magic weapon or by your Steel Defender. Fill in only one: damage to whoever was hit, or healing for one creature or object you see within 30 feet of it. The Steel Defender's own Hit Points are on the sheet.",
  steps: [
    { targets: one, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["force"], amount: { printed: true } }] },
    { targets: one, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] },
  ],
};

export const artificer: ClassUses = {
  // The EFA printing pays through the Artificer's own panel.
  "classFeature:flash of genius|artificer|tce|7|tce": [
    spend("flash-of-genius", "Flash of Genius", "flash-of-genius", "reaction", "You or a creature you see within 30 feet makes an ability check or a save. Add your Intelligence modifier to the roll."),
  ],
  "subclassFeature:guardian|artificer|tce|armorer|tce|15|tce": [
    spend("guardian", "Guardian", "guardian", "reaction", "At the end of a visible creature’s turn within 30 feet, Huge or smaller. Pull it on a failed Strength save and attack if close enough."),
  ],

  "subclassFeature:dreadnaught|artificer|efa|armorer|efa|3|efa": [{
    key: "giant", name: "Giant Stature", timing: "bonus action", cost: { pool: "giant-stature", amount: 1 },
    steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
    // Perfected Armor is held with every model, so what it adds to this one is said here.
    effect: { duration: minutes(1), ...remind("Reach is 5 feet longer. If smaller than Large, you are Large where there is room. From Artificer level 15: reach is 10 feet longer instead, you are Large or Huge, and you have Advantage on Strength checks and Strength saves.") },
  }],
  "subclassFeature:guardian|artificer|efa|armorer|efa|3|efa": [
    field({ note: "Only while Bloodied. You lose the Temporary Hit Points if you doff the armor." }),
    mark("pulse", "Thunder Pulse", "A creature that your Thunder Pulse hits.", PULSE),
  ],
  "subclassFeature:defensive field|artificer|tce|armorer|tce|3|tce": [field({
    cost: { pool: "defensive-field", amount: 1 }, note: "The Temporary Hit Points replace those you have, even if you have more. You lose them if you doff the armor.",
  })],
  "subclassFeature:thunder gauntlets|artificer|tce|armorer|tce|3|tce": [mark("pulse", "Thunder Gauntlets", "A creature that a gauntlet hits.", PULSE)],
  "subclassFeature:infiltrator|artificer|tce|armorer|tce|15|tce": [mark("glimmer", "Lightning Launcher: glimmer", "A creature that takes Lightning damage from your launcher.",
    "Sheds Dim Light for 5 feet. Disadvantage on attack rolls against the Artificer. The next attack roll against it has Advantage and on a hit deals 1d6 more Lightning damage.")],

  "subclassFeature:eldritch cannon|artificer|efa|artillerist|efa|3|efa": [...cannonAttacks(false), protector()],
  // The sheet's own Detonate takes the Reaction and removes the cannon, so this is the blast alone.
  "subclassFeature:explosive cannon|artificer|efa|artillerist|efa|9|efa": [...cannonAttacks(true),
    detonate(10, "First take Detonate on the sheet: it takes your Reaction and removes the cannon.")],
  "subclassFeature:eldritch cannon|artificer|tce|artillerist|tce|3|tce": [...cannonAttacks(false, MADE), protector(MADE)],
  "subclassFeature:explosive cannon|artificer|tce|artillerist|tce|9|tce": [...cannonAttacks(true, MADE),
    detonate(8, "You are within 60 feet of it. It is destroyed.", { timing: "action" })],

  "subclassFeature:arcane jolt|artificer|efa|battle smith|efa|9|efa": [JOLT],
  "subclassFeature:arcane jolt|artificer|tce|battle smith|tce|9|tce": [JOLT],

  "subclassFeature:reanimator's skill set|artificer|efa|reanimator|rhw|3|rhw": [{
    key: "jolt-to-life", name: "Jolt to Life", cost: { pool: "jolt-to-life", amount: 1 },
    note: "As you cast Spare the Dying. Its target is healed. Others you choose within 10 feet of it save.",
    steps: [
      { targets: one, test: null, results: [{ on: "always", kind: "heal", amount: LEVEL }] },
      blast("lightning", { printed: true }),
    ],
  }],
};
