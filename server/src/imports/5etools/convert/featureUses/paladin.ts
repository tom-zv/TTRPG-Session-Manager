import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { one, type ClassUses } from "./shared.js";

/** One point for each Hit Point and five for each condition, in one use. */
const layOnHands = (key: string, timing: "action" | "bonus action", conditions: StandardCondition[], more: Pick<FeatureUse, "note" | "replaces"> = {}): FeatureUse => ({
  key, name: "Lay on Hands", timing, cost: { pool: "lay-on-hands", per: { hp: 1, condition: 5 } }, ...more,
  steps: [{ targets: one, test: null, results: [{ on: "always", kind: "heal", amount: "byHand" }, { on: "always", kind: "end", conditions }] }],
});

export const paladin: ClassUses = {
  "classFeature:lay on hands|paladin|xphb|1|xphb": [layOnHands("touch", "bonus action", ["poisoned"])],
  "classFeature:restoring touch|paladin|xphb|14|xphb": [layOnHands("touch-14", "bonus action",
    ["poisoned", "blinded", "charmed", "deafened", "frightened", "paralyzed", "stunned"], { replaces: "touch" })],
  "classFeature:lay on hands|paladin|phb|1|phb": [layOnHands("touch", "action", ["poisoned"],
    { note: "Hit Points or cures, not both. Nothing for Undead and Constructs. Each poison costs 5: for a second one, a disease, or a poison without the condition, take 5 more on the sheet." })],
};
