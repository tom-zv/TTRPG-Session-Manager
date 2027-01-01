import { rollBonus, change, next, remind } from "../effectRules.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { one, type ClassUses } from "./shared.js";

// The Warcraft Demon Hunter's own. What it takes from the Ranger is in `ranger.ts`.

export const demonHunter: ClassUses = {
  "subclassFeature:soul cleave|demon hunter|wow|demon hunter|wow|3|wow": [{
    key: "soul-cleave", name: "Soul Cleave", cost: { pool: "soul-fragments", amount: 1 }, limit: "turn",
    note: "Replace one attack. Each creature within 10 feet saves. Heal by your Wisdom modifier for each failed save. Enter the total for all failures. A modifier of zero or less heals nothing.",
    steps: [saves("dex", some, { kind: "damage", damageTypes: ["psychic"], amount: { printed: true } }),
      gives(self, { kind: "heal", if: "at least one creature failed its save", amount: "byHand" })],
  }],
  "subclassFeature:torment|demon hunter|wow|demon hunter|wow|7|wow": [{
    key: "aura-of-pain", name: "Torment: Aura of Pain", limit: "turn", note: "Once per turn on a hit with a weapon or Ranger spell attack against your Hunter's Mark. Choose this or Chaos Strike.",
    steps: [gives(one, effect)], effect: { duration: next("source", "end"), ...change(rollBonus("save", "-1d4", { when: "on the next save" })), ...remind("End after the next save.") },
  }],
};
