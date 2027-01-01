/** What the GM reviews before choosing a PC's starting HP. Start refuses if any of it has changed. */
export interface OpeningVitals {
  /** The sheet's stored revision, before Start releases the fight being replaced. */
  carryRevision: number;
  currentHp: number;
  /** The own maximum. */
  maxHp: number;
  /** With what runs on them in preparation. It is what "full" means. */
  fullHp: number;
  tempHp: number;
  /** The running copy Start would take the PC from, or null while no fight holds it. */
  source: { encounterId: number; instanceId: number } | null;
}

/** One GM read of a board in setup, resolved as a Start at that moment would. */
export interface OpeningHpReview {
  /** Send as `expectedVersion`. The vitals, sources and party can change without moving it. */
  version: number;
  /** Every party PC that Start would claim. Send `reviewed` back unchanged with the choice. */
  party: { instanceId: number; reviewed: OpeningVitals }[];
  /** PCs on another side that Start would claim too. They take no choice; preparation shows their HP. */
  others: { instanceId: number; reviewed: OpeningVitals }[];
  /** Instances of opening party PCs that Start cannot claim, because another fight holds them. */
  unavailable: number[];
}
