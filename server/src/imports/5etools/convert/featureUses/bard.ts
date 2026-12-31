import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { impose, minutes, remind, repeat } from "../effectRules.js";
import { effect, gives, saves, self, some } from "./martial.js";
import { one, type ClassUses } from "./shared.js";

const inspiration = (minutes: number, note: string, reminder: string): FeatureUse => ({
  key: "inspire", name: "Bardic Inspiration", timing: "bonus action", cost: { pool: "bardic-inspiration", amount: 1 }, note,
  steps: [{ targets: one, test: null, results: [{ on: "always", kind: "effect" }] }],
  effect: { duration: { kind: "minutes", count: minutes, anchor: "source", boundary: "start" }, shows: "printed",
    reminders: [{ context: "active", text: reminder }] },
});

/** The sheet has no counter for it. Command itself is cast beside it. */
const majesty = (again: string): FeatureUse[] => [{
  key: "mantle-of-majesty", name: "Mantle of Majesty", timing: "bonus action", concentration: true, note: `Once until you finish a Long Rest${again}. Cast Command with it as well.`,
  steps: [gives(self, effect)],
  effect: { duration: minutes(1), ...remind("Can cast Command as a Bonus Action without a slot. A creature the Bard has Charmed fails its save against it.") },
}];

export const bard: ClassUses = {
  "classFeature:bardic inspiration|bard|xphb|1|xphb": [inspiration(60, "Somebody else within 60 feet who sees or hears you. One die each.",
    "Roll the die after a failed D20 Test and add it. End this once it is rolled.")],
  "classFeature:bardic inspiration|bard|phb|1|phb": [inspiration(10, "Somebody else within 60 feet who hears you. One die each.",
    "Add the die to one check, attack roll or save before its outcome is told. End this once it is rolled.")],
  "subclassFeature:beguiling magic|bard|xphb|glamour|xphb|3|xphb": [{
    key: "beguile", name: "Beguiling Magic", cost: { pool: "beguiling-magic", amount: 1 },
    note: "Right after you cast an Enchantment or Illusion spell with a slot. A creature you see within 60 feet. One Bardic Inspiration gives the use back.",
    steps: [saves("wis", one, effect)],
    effect: { duration: minutes(1), ...repeat("wis"), variants: [
      { key: "charmed", name: "Charmed", rules: impose("charmed") }, { key: "frightened", name: "Frightened", rules: impose("frightened") }] },
  }],
  "subclassFeature:mantle of inspiration|bard|xphb|glamour|xphb|3|xphb": [{
    key: "mantle", name: "Mantle of Inspiration", timing: "bonus action", cost: { pool: "bardic-inspiration", amount: 1 },
    note: "Others within 60 feet, as many as your Charisma modifier and at least one. Twice what the Bardic Inspiration die shows. Each can then move up to its Speed as a Reaction, without Opportunity Attacks.",
    steps: [gives(some, { kind: "tempHp", amount: "byHand" })],
  }],
  "subclassFeature:mantle of majesty|bard|xphb|glamour|xphb|6|xphb": majesty(", or for a slot of level 3 or higher"),
  "subclassFeature:mantle of majesty|bard|phb|glamour|xge|6|xge": majesty(""),
  "subclassFeature:unbreakable majesty|bard|xphb|glamour|xphb|14|xphb": [{
    key: "majesty", name: "Unbreakable Majesty", timing: "bonus action", cost: { pool: "unbreakable-majesty", amount: 1 }, steps: [gives(self, effect)],
    effect: { duration: minutes(1), endsWhen: ["sourceIncapacitated"], ...remind("The first hit of each attacker on a turn misses if it fails a Charisma save against the Bard's spell save DC.") },
  }],
};
