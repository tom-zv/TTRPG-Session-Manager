import type { PcFeature, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { monkPool, pcMonk, type PcMonkGrant } from "./grants.js";

const reactions = new Set<PcMonkGrant>(["deflect", "fall", "redirect", "oldRedirect", "sunShield", "body", "elusive", "mist", "opportunist", "disciple"]);

/** The named entry is the initial reaction. Any decision after damage was reduced is a separate step. */
export function monkReactions(sheet: PcSheet) {
  const ids = new Map<PcFeature["id"], PcMonkGrant>();
  for (const [grant, feature] of pcMonk(sheet.build)?.features ?? []) if (reactions.has(grant)) ids.set(feature.id, grant);
  return ids;
}

/** Redirect Attack costs Focus and Draconic Presence has its own use. The others start free. */
export function monkReactionPools(sheet: PcSheet, grant: PcMonkGrant): PcPoolView[] {
  const key = grant === "redirect" || grant === "oldRedirect" ? "focus-points" : grant === "disciple" ? "draconic-presence" : undefined;
  const monk = key && pcMonk(sheet.build);
  const pool = monk && monkPool(monk, sheet, key);
  return pool ? [pool] : [];
}
