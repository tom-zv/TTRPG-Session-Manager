import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { one, type ClassUses } from "./shared.js";

const inspiration = (minutes: number, note: string, reminder: string): FeatureUse => ({
  key: "inspire", name: "Bardic Inspiration", timing: "bonus action", cost: { pool: "bardic-inspiration", amount: 1 }, note,
  steps: [{ targets: one, test: null, results: [{ on: "always", kind: "effect" }] }],
  effect: { duration: { kind: "minutes", count: minutes, anchor: "source", boundary: "start" }, shows: "printed",
    reminders: [{ context: "active", text: reminder }] },
});

export const bard: ClassUses = {
  "classFeature:bardic inspiration|bard|xphb|1|xphb": [inspiration(60, "Somebody else within 60 feet who sees or hears you. One die each.",
    "Roll the die after a failed D20 Test and add it. End this once it is rolled.")],
  "classFeature:bardic inspiration|bard|phb|1|phb": [inspiration(10, "Somebody else within 60 feet who hears you. One die each.",
    "Add the die to one check, attack roll or save before its outcome is told. End this once it is rolled.")],
};
