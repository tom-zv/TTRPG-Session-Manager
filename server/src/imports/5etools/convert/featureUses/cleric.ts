import type { EffectDuration } from "shared/DTO/effects/types.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { UseTargets } from "shared/domain/dnd5e/useRules.js";
import { manual, minutes, remind } from "../effectRules.js";
import { effect, gives, self } from "./martial.js";
import { channel, LEVEL, one, type ClassUses } from "./shared.js";

const undead: UseTargets = { who: "creatures", count: null, creatureTypes: ["undead"] };

const duplicity = (key: string, text: string, more: Pick<FeatureUse, "replaces" | "steps">): FeatureUse => ({
  key, name: "Invoke Duplicity", ...channel, timing: "bonus action", note: "An illusion of you in a free space you see within 30 feet.", ...more,
  effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated"],
    ...remind(`Can cast from the illusion's space. ${text} A Bonus Action moves it up to 30 feet, within 120 feet of the Cleric. Ends when dismissed.`) },
});

const blessing = (note: string, duration: EffectDuration): FeatureUse[] => [{
  key: "blessing", name: "Blessing of the Trickster", timing: "action", note: `${note} An earlier blessing ends.`,
  steps: [gives(one, effect)], effect: { duration, ...remind("Advantage on Dexterity (Stealth) checks.") },
}];

export const cleric: ClassUses = {
  "subclassFeature:blessing of the trickster|cleric|xphb|trickery|xphb|3|xphb": blessing("You or somebody willing within 30 feet. It lasts until your Long Rest.", manual),
  "subclassFeature:blessing of the trickster|cleric|phb|trickery|phb|1|phb": blessing("Somebody else who is willing, by touch.", minutes(60)),
  "subclassFeature:invoke duplicity|cleric|xphb|trickery|xphb|3|xphb": [
    duplicity("duplicity", "Attack rolls have Advantage against a creature within 5 feet of both that sees it.", { steps: [gives(self, effect)] })],
  "subclassFeature:improved duplicity|cleric|xphb|trickery|xphb|17|xphb": [
    duplicity("duplicity-17", "The Cleric's and allies' attack rolls have Advantage against a creature within 5 feet of it.", { replaces: "duplicity", steps: [gives(self, effect),
      { when: ["ends"], targets: one, test: null, results: [{ on: "always", kind: "heal", amount: LEVEL }] }] })],
  "subclassFeature:improved warding flare|cleric|xphb|light|xphb|6|xphb": [{
    key: "flare", name: "Improved Warding Flare", note: "With Warding Flare. Whoever was attacked.",
    steps: [gives(one, { kind: "tempHp", amount: { dice: { base: 2, sides: 6 }, plus: [{ of: "wis" }] } })],
  }],
  "subclassFeature:corona of light|cleric|xphb|light|xphb|17|xphb": [{
    key: "corona", name: "Corona of Light", timing: "action", cost: { pool: "corona-of-light", amount: 1 }, steps: [gives(self, effect)],
    effect: { duration: minutes(1), ...remind("Bright Light for 60 feet. Enemies in it have Disadvantage on saves against Radiance of the Dawn and spells that deal Fire or Radiant damage. Ends when dismissed.") },
  }],
  "classFeature:improved blessed strikes|cleric|xphb|14|xphb": [{
    key: "vitality", name: "Improved Potent Spellcasting", note: "If you chose Potent Spellcasting. As a Cleric cantrip deals damage: you or somebody within 60 feet.",
    steps: [gives(one, { kind: "tempHp", amount: { plus: [{ of: "wis", times: 2 }] } })],
  }],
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
