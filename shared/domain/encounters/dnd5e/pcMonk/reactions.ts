import type { PcFeature, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { linkedPayer } from "../pcSpellGrants.js";
import { pcMonk, type PcMonkGrant } from "./grants.js";

const reactions = new Set<PcMonkGrant>(["deflect", "fall", "redirect", "oldRedirect", "sunShield", "body", "elusive", "mist", "opportunist", "disciple"]);
/** Redirect Attack costs Focus and Draconic Presence has its own use. The others start free. */
const costs: Partial<Record<PcMonkGrant, string>> = { redirect: "focus-points", oldRedirect: "focus-points", disciple: "draconic-presence" };

/** Each reaction with the counters that pay for it, or null when its price has no counter. Any decision after damage was
 * reduced is a separate step. */
export function monkReactions(sheet: PcSheet) {
  const pools = new Map<PcFeature["id"], PcPoolView[] | null>();
  for (const [grant, feature] of pcMonk(sheet.build)?.features ?? []) {
    if (!reactions.has(grant)) continue;
    const cost = costs[grant];
    const payer = cost && linkedPayer(sheet, feature, cost);
    pools.set(feature.id, !cost ? [] : payer ? [payer] : null);
  }
  return pools;
}
