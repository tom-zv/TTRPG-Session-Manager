import type { PcMasteryOfDeath } from "shared/DTO/pcSheets/monk.js";
import type { DamageHit } from "./damageReview.js";

/** SCAG p131 and XPHB p118 share the same replacement point. Sentinel also
 * distinguishes outright death and restores HP after the drop to one. */
export interface DeathPrevention extends PcMasteryOfDeath {
  sentinel?: { maxHp: number; regain: number };
}

export const preventsZero = (offer: DeathPrevention, damage: number) =>
  damage >= offer.threshold && (!offer.sentinel || damage - offer.threshold < offer.sentinel.maxHp);

/** As many distinct recipients as one HP batch accepts. */
export const MAX_DAMAGE_RECIPIENTS = 500;

/**
 * What one viewer may use to work out a hit on a running board, all read at one moment. A preview
 * permits nothing: applying the hit needs its own check of access, run, participants and defenses.
 */
export interface DamagePreview {
  encounterId: number;
  /** The fight. Null while a fight from before runs were recorded has no recorded action yet. */
  runId: string | null;
  /** Board version. Defenses, control and party placement can change without moving it. */
  version: number;
  /** Null when the request asked for no combatant as source. */
  source: DamageHit["source"];
  /** In the order asked. A `settled` recipient looks the same whatever defenses it has. */
  recipients: (Pick<DamageHit, "recipient" | "facts"> & {
    masteryOffer?: DeathPrevention;
    /** Damage raises no check of what it concentrates on. Said only to who may read its rules. */
    keepsConcentration?: true;
  })[];
}
