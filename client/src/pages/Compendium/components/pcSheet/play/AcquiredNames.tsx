import type { PcFeature } from "shared/DTO/pcSheets/types.js";

/** Every acquired feature: structured features, then legacy stat-block rows (shown under Custom). */
export function acquiredFeatures(features: PcFeature[], legacy: PcFeature[]): PcFeature[] {
  return [...features, ...legacy];
}
