import type { PcFeatureGrant } from "shared/DTO/pcSheets/types.js";

/** Every acquired grant: structured features, then legacy stat-block rows (shown under Custom). */
export function acquiredGrants(features: PcFeatureGrant[], legacy: PcFeatureGrant[]): PcFeatureGrant[] {
  return [...features, ...legacy];
}
