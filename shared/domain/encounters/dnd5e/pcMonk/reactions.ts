import type { PcFeature, PcSheet } from "shared/DTO/pcSheets/types.js";
import { monkPool, pcMonk, type PcMonkGrant } from "./grants.js";
import { monkState, monkVitals } from "./state.js";
import { pcIncapacitated } from "../pcConditions.js";

const reactions = new Set<PcMonkGrant>(["deflect", "fall", "redirect", "oldRedirect", "sunShield", "body", "elusive", "mist", "opportunist", "disciple"]);

/** The named entry is the initial reaction. Any decision after damage was reduced is a separate step. */
export function monkReactions(sheet: PcSheet) {
  const monk = pcMonk(sheet.build);
  const ids = new Map<PcFeature["id"], PcMonkGrant>();
  if (!monk) return ids;
  const vitals = monkVitals(sheet);
  if (pcIncapacitated(vitals)) return ids;
  const { effects } = monkState(monk, sheet.play, vitals);
  for (const [grant, feature] of monk.features) {
    if (!reactions.has(grant)) continue;
    if (grant === "body" && !effects.some(effect => effect.key === "body" || effect.key === "awakened")) continue;
    if (grant === "sunShield" && effects.some(effect => effect.key === "sunOff")) continue;
    if (grant === "disciple" && (effects.some(effect => effect.key === "presence") || !monkPool(monk, sheet, "draconic-presence")?.current)) continue;
    if (grant === "mist" && !effects.some(effect => effect.key.startsWith("mist-"))) continue;
    ids.set(feature.id, grant);
  }
  return ids;
}
