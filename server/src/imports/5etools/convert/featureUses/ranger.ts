import { impose, manual, minutes, next, remind, repeat } from "../effectRules.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { one, type ClassUses } from "./shared.js";

export const ranger: ClassUses = {
  "classFeature:tireless|ranger|xphb|10|xphb": [{
    key: "tireless", name: "Tireless", timing: "action", cost: { pool: "tireless", amount: 1 },
    steps: [gives(self, { kind: "tempHp", amount: { dice: { base: 1, sides: 8 }, plus: [{ of: "wis" }] } })],
  }],
  "classFeature:nature's veil|ranger|xphb|14|xphb": [{
    key: "veil", name: "Nature's Veil", timing: "bonus action", cost: { pool: "nature-s-veil", amount: 1 },
    steps: [gives(self, effect)], effect: { duration: next("source", "end"), ...impose("invisible") },
  }],
  "subclassFeature:beguiling twist|ranger|xphb|fey wanderer|xphb|7|xphb": [{
    key: "twist", name: "Beguiling Twist", timing: "reaction", note: "After you or somebody you see within 120 feet saved against being Charmed or Frightened. On another creature within 120 feet.",
    steps: [saves("wis", one, effect)],
    effect: { duration: minutes(1), ...repeat("wis"), variants: [
      { key: "charmed", name: "Charmed", rules: impose("charmed") }, { key: "frightened", name: "Frightened", rules: impose("frightened") }] },
  }],
  "subclassFeature:stalker's flurry|ranger|xphb|gloom stalker|xphb|11|xphb": [{
    key: "mass-fear", name: "Mass Fear", note: "With Dreadful Strike. Its target and every creature within 10 feet of that.",
    steps: [saves("wis", some, effect)], effect: { duration: next("source", "start"), ...impose("frightened") },
  }],
  "subclassFeature:defensive tactics|ranger|xphb|hunter|xphb|7|xphb": [{
    key: "multiattack-defense", name: "Multiattack Defense", note: "If this is the tactic you chose. The creature that hit you.",
    steps: [gives(one, effect)], effect: { duration: manual, ...remind("Disadvantage on its other attack rolls against the Ranger. Ends with this turn.") },
  }],
  "subclassFeature:superior hunter's defense|ranger|xphb|hunter|xphb|15|xphb": [{
    key: "hunters-defense", name: "Superior Hunter's Defense", timing: "reaction", note: "As you take damage.",
    steps: [gives(self, effect)], effect: { duration: manual, ...remind("Resistance to the type of damage that set this off. Ends with this turn.") },
  }],
};
