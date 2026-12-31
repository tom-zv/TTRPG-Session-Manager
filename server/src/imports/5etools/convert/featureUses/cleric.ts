import type { UseTargets } from "shared/domain/dnd5e/useRules.js";
import { channel, one, type ClassUses } from "./shared.js";

const undead: UseTargets = { who: "creatures", count: null, creatureTypes: ["undead"] };

export const cleric: ClassUses = {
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
