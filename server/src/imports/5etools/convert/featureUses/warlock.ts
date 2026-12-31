import { impose, manual, next, remind } from "../effectRules.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { bond, HALF_LEVEL, one, type ClassUses } from "./shared.js";

const STEP = "As you cast Misty Step. One Step of the Fey each time.";
const LEFT = `${STEP} Whoever is within 5 feet of the space you left`;

export const warlock: ClassUses = {
  "subclassFeature:steps of the fey|warlock|xphb|archfey|xphb|3|xphb": [
    { key: "refreshing-step", name: "Refreshing Step", note: `${STEP} You or somebody you see within 10 feet.`,
      steps: [gives(one, { kind: "tempHp", amount: { dice: { base: 1, sides: 10 } } })] },
    { key: "taunting-step", name: "Taunting Step", note: `${LEFT}.`, steps: [saves("wis", some, effect)],
      effect: { duration: next("source", "start"), ...remind("Disadvantage on attack rolls against anybody but the Warlock.") } },
  ],
  "subclassFeature:misty escape|warlock|xphb|archfey|xphb|6|xphb": [
    { key: "disappearing-step", name: "Disappearing Step", note: STEP, steps: [gives(self, effect)],
      effect: { duration: next("source", "start"), ...impose("invisible"), ...remind("Ends at once after an attack roll, damage dealt or a spell cast.") } },
    { key: "dreadful-step", name: "Dreadful Step", note: `${LEFT} or of the one you reach.`,
      steps: [saves("wis", some, { kind: "damage", damageTypes: ["psychic"], amount: { dice: { base: 2, sides: 10 } } })] },
  ],
  "subclassFeature:celestial resilience|warlock|xphb|celestial|xphb|10|xphb": [{
    key: "resilience", name: "Celestial Resilience", note: "After Magical Cunning or a rest. Up to five creatures you see beside you.",
    steps: [gives(self, { kind: "tempHp", amount: { plus: [{ of: "classLevel" }, { of: "cha" }] } }),
      gives({ who: "creatures", count: { base: 5 } }, { kind: "tempHp", amount: { plus: [...HALF_LEVEL.plus!, { of: "cha" }] } })],
  }],
  "subclassFeature:searing vengeance|warlock|xphb|celestial|xphb|14|xphb": [{
    key: "vengeance", name: "Searing Vengeance", cost: { pool: "searing-vengeance", amount: 1 },
    note: "As you or an ally within 60 feet is about to make a Death Save: it regains half its Hit Point maximum and can stand up. Then those you choose within 30 feet of it.",
    steps: [gives(one, { kind: "heal", amount: "byHand" }),
      gives(some, { kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 2, sides: 8 }, plus: [{ of: "cha" }] } }, effect)],
    effect: { duration: manual, ...impose("blinded"), ...remind("Ends with this turn.") },
  }],
  "subclassFeature:dark one's blessing|warlock|xphb|fiend|xphb|3|xphb": [{
    key: "blessing", name: "Dark One's Blessing", note: "As you bring an enemy to 0 Hit Points, or anybody does within 10 feet of you.",
    steps: [gives(self, { kind: "tempHp", amount: { plus: [{ of: "classLevel" }, { of: "cha" }], atLeast: 1 } })],
  }],
  "subclassFeature:hurl through hell|warlock|xphb|fiend|xphb|14|xphb": [{
    key: "hurl", name: "Hurl Through Hell", limit: "turn", cost: { pool: "hurl-through-hell", amount: 1 }, note: "The creature you hit with an attack roll. A Pact Magic slot gives the use back.",
    steps: [saves("cha", one, { kind: "damage", if: "it is no Fiend", damageTypes: ["psychic"], amount: { dice: { base: 8, sides: 10 } } }, effect)],
    effect: { duration: next("source", "end"), ...impose("incapacitated"), ...remind("Gone from the fight. Comes back to its space, or the nearest free one.") },
  }],
  "subclassFeature:awakened mind|warlock|xphb|great old one|xphb|3|xphb": [bond("awakened-mind", "Awakened Mind", "Warlock")],
  "subclassFeature:clairvoyant combatant|warlock|xphb|great old one|xphb|6|xphb": [{
    key: "clairvoyant", name: "Clairvoyant Combatant", cost: { pool: "clairvoyant-combatant", amount: 1 }, note: "As you bond with it by Awakened Mind. A Pact Magic slot gives the use back.",
    steps: [saves("wis", one, effect)],
    effect: { duration: manual, ...remind("Disadvantage on attack rolls against the Warlock, whose own against it have Advantage. Ends with the bond.") },
  }],
  "optionalFeature:eldritch smite|xphb": [{
    key: "smite", name: "Eldritch Smite", limit: "turn", note: "On a hit with your pact weapon, for a Pact Magic slot: 1d8 Force damage and 1d8 for each slot level go into the attack. A Huge or smaller target can fall as well.",
    steps: [gives(one, effect)], effect: { duration: manual, ...impose("prone") },
  }],
  "optionalFeature:gaze of two minds|xphb": [{
    key: "gaze", name: "Gaze of Two Minds", timing: "bonus action", note: "A willing creature you touch. On later turns another Bonus Action keeps it up on the same plane.",
    steps: [gives(one, effect)],
    effect: { duration: next("source", "end"), ...remind("The Warlock perceives through its senses, and can cast from its space while within 60 feet of it.") },
  }],
};
