import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { ClassUses } from "./shared.js";

const secondWind: FeatureUse = {
  key: "second-wind", name: "Second Wind", timing: "bonus action", cost: { pool: "second-wind", amount: 1 },
  steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }],
};

const actionSurge = (note: string): FeatureUse => ({
  key: "action-surge", name: "Action Surge", cost: { pool: "action-surge", amount: 1 }, note,
  steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "extraAction" }] }],
});

export const fighter: ClassUses = {
  "classFeature:second wind|fighter|xphb|1|xphb": [secondWind],
  "classFeature:second wind|fighter|phb|1|phb": [secondWind],
  "classFeature:second wind|warrior sidekick|tce|2|tce": [secondWind],
  "classFeature:action surge|fighter|xphb|2|xphb": [actionSurge("On your turn, and once a turn. Not for the Magic action.")],
  "classFeature:action surge|fighter|phb|2|phb": [actionSurge("On your turn, and once a turn.")],
};
